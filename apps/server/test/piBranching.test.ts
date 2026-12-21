import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import { getProviderSession } from "../src/provider/providerSessions.ts";
import {
  FAKE_PI,
  createThread,
  ended,
  fakePiAdapter,
  id,
  messageCommand,
  runStatus,
  singleAgent,
  tempDir,
  waitForProjection,
} from "./helpers.ts";

// 原生分支(pi):回退、分支到新对话时在 pi 自己的会话上截断 / 复制,不再把对话写成文字交给新会话。
// fake pi 的 `history` 回复会话里这条之前的用户消息,带交接时写 `history[handoff]:`。

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(args: string[] = []) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakePiAdapter(process.execPath, [FAKE_PI, ...args], tempDir("ade-pi-"))),
  });
  updateServerSettings(core.db, { responseStreaming: "realtime" });
  cores.push(core);
  return core;
}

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

const lastReply = (p: Parameters<Parameters<typeof waitForProjection>[2]>[0]) =>
  p.turnItems.filter((i) => i.type === "assistant_message").at(-1)?.text ?? "";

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
  return lastReply(projection);
}

describe("pi native branching", () => {
  it("rewinds by forking pi's session before the redone turn, without a text handoff", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const one = await say(core, threadId, "alpha");
    const two = await say(core, threadId, "beta");
    await say(core, threadId, "gamma");
    await anchored(core, two.runId);
    const before = getProviderSession(core.db, threadId, "pi");

    expect(await rewind(core, threadId, two.runId, "delta history")).toBe("history: alpha");
    // pi 截出来的是新会话;之后的回合接着用它,历史里是截断后的对话加新的这轮
    const after = getProviderSession(core.db, threadId, "pi");
    expect(after).not.toBe(before);
    expect((await say(core, threadId, "again history")).reply).toBe(
      "history: alpha | delta history",
    );

    // 回退到第一轮:截完什么都不剩,当作新会话,第一轮本来也没有历史可交
    await anchored(core, one.runId);
    expect(await rewind(core, threadId, one.runId, "fresh history")).toBe("history: ");
  });

  it("keeps the session across a server restart after a rewind", async () => {
    const dir = tempDir("ade-pi-");
    const dbPath = `${tempDir("ade-db-")}/zulv.sqlite`;
    const boot = () => {
      const core = startCore({
        dbPath,
        agents: singleAgent(fakePiAdapter(process.execPath, [FAKE_PI], dir)),
      });
      updateServerSettings(core.db, { responseStreaming: "realtime" });
      return core;
    };
    let core = boot();
    const { threadId } = createThread(core);
    await say(core, threadId, "alpha");
    const two = await say(core, threadId, "beta");
    await anchored(core, two.runId);
    await rewind(core, threadId, two.runId, "gamma");
    await core.close();

    core = boot();
    cores.push(core);
    expect((await say(core, threadId, "later history")).reply).toBe("history: alpha | gamma");
  });

  it("falls back to a fresh session with a text handoff when pi cannot fork", async () => {
    const core = start(["--no-fork"]);
    const { threadId } = createThread(core);
    await say(core, threadId, "alpha");
    const two = await say(core, threadId, "beta");
    // 老版本没有 get_fork_messages:没有锚点,回退时会话作废,走文字交接
    expect(
      core.db.prepare("SELECT anchor FROM provider_run_anchors WHERE run_id = ?").get(two.runId),
    ).toMatchObject({ anchor: null });
    expect(await rewind(core, threadId, two.runId, "gamma history")).toBe("history[handoff]: ");
  });

  it("forks a thread by copying pi's session, cut before the first turn not copied", async () => {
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
    // 分支点在最后一轮:整个复制
    const whole = id("thread");
    core.sink.dispatch({
      type: "thread.fork",
      commandId: id("cmd"),
      threadId: whole,
      sourceThreadId: branch,
      throughRunId: loadRuns(core, branch).at(-1)!,
      title: "whole",
    });
    expect((await say(core, whole, "copy history")).reply).toBe(
      "history: alpha | beta | delta history",
    );
  });
});

const loadRuns = (core: Core, threadId: string): string[] =>
  (
    core.db
      .prepare("SELECT run_id FROM projection_runs WHERE thread_id = ? ORDER BY ordinal")
      .all(threadId) as Array<{ run_id: string }>
  ).map((row) => row.run_id);
