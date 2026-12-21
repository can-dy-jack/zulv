import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import { getProviderSession } from "../src/provider/providerSessions.ts";
import {
  FAKE_AGENT,
  createThread,
  ended,
  fakeAgentAdapter,
  id,
  messageCommand,
  runStatus,
  singleAgent,
  tempDir,
  waitForProjection,
} from "./helpers.ts";

// 原生分支(ACP 的 Session Cursors,Claude):回退、分支到新对话时在 agent 自己的会话上截断 / 复制,不把对话写成文字。
// fake agent 的 `--cursors=DIR` 模拟 claude-agent-acp(见 fake-agent.ts),`history` 回复会话里这条之前的用户消息,
// 带交接时写 `history[handoff]:`。

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

const AGENT = "acp";

function boot(dir: string, args: string[] = [], dbPath = ":memory:") {
  const core = startCore({
    dbPath,
    agents: singleAgent(
      fakeAgentAdapter(process.execPath, [FAKE_AGENT, `--cursors=${dir}`, ...args]),
    ),
  });
  updateServerSettings(core.db, { responseStreaming: "realtime" });
  return core;
}

function start(args: string[] = []) {
  const core = boot(tempDir("ade-acp-cursors-"), args);
  cores.push(core);
  return core;
}

type Projection = Parameters<Parameters<typeof waitForProjection>[2]>[0];
const lastReply = (p: Projection) =>
  p.turnItems
    .filter((i) => i.type === "assistant_message")
    .at(-1)
    ?.text.trim() ?? "";

async function say(core: Core, threadId: string, text: string) {
  const command = messageCommand(threadId, text);
  core.sink.dispatch(command);
  const projection = await waitForProjection(
    core,
    threadId,
    (p) => runStatus(p, command.runId) === "completed",
  );
  return { runId: command.runId, reply: lastReply(projection) };
}

/** 锚点是回合进行中异步报上来的:等它落库。 */
async function anchored(core: Core, runId: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = core.db
      .prepare("SELECT anchor FROM provider_run_anchors WHERE run_id = ?")
      .get(runId) as { anchor: string | null } | undefined;
    if (row?.anchor != null) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no anchor for ${runId}`);
}

async function rewind(core: Core, threadId: string, fromRunId: string, text: string) {
  const runId = id("run");
  core.sink.dispatch({
    type: "thread.rewind",
    commandId: id("cmd"),
    threadId,
    fromRunId,
    runId,
    itemId: id("item"),
    text,
  });
  const projection = await waitForProjection(
    core,
    threadId,
    (p) => p.runs.some((r) => r.id === runId) && ended(p),
  );
  expect(runStatus(projection, runId)).toBe("completed");
  return { runId, reply: lastReply(projection) };
}

describe("ACP native branching (session cursors)", () => {
  it("rewinds Claude's session in place, again and again, without a text handoff", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const one = await say(core, threadId, "alpha");
    const two = await say(core, threadId, "beta");
    await say(core, threadId, "gamma");
    // 第一轮之前没有东西,Claude 不给游标
    expect(
      core.db.prepare("SELECT anchor FROM provider_run_anchors WHERE run_id = ?").get(one.runId),
    ).toMatchObject({ anchor: null });
    await anchored(core, two.runId);
    const before = getProviderSession(core.db, threadId, AGENT);

    const redo = await rewind(core, threadId, two.runId, "delta history");
    expect(redo.reply).toBe("history: alpha");
    // 原地截断:还是那个会话
    expect(getProviderSession(core.db, threadId, AGENT)).toBe(before);
    // 截断前接回时回放过历史,重发的这条也有锚点:能接着再回退
    await anchored(core, redo.runId);
    expect((await rewind(core, threadId, redo.runId, "epsilon history")).reply).toBe(
      "history: alpha",
    );
    expect((await say(core, threadId, "again history")).reply).toBe(
      "history: alpha | epsilon history",
    );
  });

  it("forks at the cursor when the agent cannot rewind in place, and hands off once the cursor is stale", async () => {
    // claude-agent-acp 0.118 之前:没有 session/rewind,复制出来的会话 uuid 全是新的
    const core = start(["--no-rewind"]);
    const { threadId } = createThread(core);
    await say(core, threadId, "alpha");
    const two = await say(core, threadId, "beta");
    const three = await say(core, threadId, "gamma");
    await anchored(core, three.runId);
    const before = getProviderSession(core.db, threadId, AGENT);

    expect((await rewind(core, threadId, three.runId, "delta history")).reply).toBe(
      "history: alpha | beta",
    );
    expect(getProviderSession(core.db, threadId, AGENT)).not.toBe(before);
    // 第二轮的锚点是原会话的,在复制出来的会话上不认:退回文字交接
    await anchored(core, two.runId);
    expect((await rewind(core, threadId, two.runId, "zeta history")).reply).toBe(
      "history[handoff]:",
    );
  });

  it("keeps the rewound session across a server restart", async () => {
    const dir = tempDir("ade-acp-cursors-");
    const dbPath = `${tempDir("ade-db-")}/zulv.sqlite`;
    let core = boot(dir, [], dbPath);
    const { threadId } = createThread(core);
    await say(core, threadId, "alpha");
    const two = await say(core, threadId, "beta");
    await anchored(core, two.runId);
    await rewind(core, threadId, two.runId, "gamma");
    await core.close();

    core = boot(dir, [], dbPath);
    cores.push(core);
    const later = await say(core, threadId, "later history");
    expect(later.reply).toBe("history: alpha | gamma");
    // 重启后接回时回放过历史:接回后的第一轮也有锚点
    await anchored(core, later.runId);
  });

  it("forks a thread by copying Claude's session, cut before the first turn not copied", async () => {
    const core = start();
    const { threadId: source } = createThread(core);
    await say(core, source, "alpha");
    const two = await say(core, source, "beta");
    const three = await say(core, source, "gamma");
    await anchored(core, three.runId);

    const branch = id("thread");
    core.sink.dispatch({
      type: "thread.fork",
      commandId: id("cmd"),
      threadId: branch,
      sourceThreadId: source,
      throughRunId: two.runId,
      title: "branch",
    });
    expect((await say(core, branch, "delta history")).reply).toBe("history: alpha | beta");
    // 源线程的会话不受影响
    expect((await say(core, source, "more history")).reply).toBe("history: alpha | beta | gamma");
  });
});
