import type { ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import {
  FAKE_AGENT,
  createThread,
  fakeAgentAdapter,
  id,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start() {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--autonomous"])),
  });
  cores.push(core);
  return core;
}

const settled = (p: ThreadProjection) =>
  p.runs.every((run) => !["starting", "running", "waiting", "queued"].includes(run.status));
const agentRuns = (p: ThreadProjection) => p.runs.filter((run) => run.origin === "agent");
const textOf = (p: ThreadProjection, runId: string) =>
  p.turnItems
    .filter((item) => item.runId === runId && item.type === "assistant_message")
    .map((item) => item.text)
    .join("");

describe("agent-initiated turns (fake ACP agent with --autonomous)", () => {
  it("a goal that keeps going after the prompt returns becomes one run without a user message", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "goal: finish it"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) =>
        agentRuns(p).length === 1 &&
        settled(p) &&
        textOf(p, agentRuns(p)[0]!.id).includes("turn 2"),
    );

    expect(projection.runs.map((run) => [run.ordinal, run.status, run.origin ?? "user"])).toEqual([
      [1, "completed", "user"],
      [2, "completed", "agent"],
    ]);
    const auto = agentRuns(projection)[0]!;
    // 两个相邻的自发回合合并成了一个 run
    expect(textOf(projection, auto.id)).toBe("auto turn 1 auto turn 2 ");
    expect(auto.startedAt).not.toBeNull();
    expect(auto.agentId).toBeDefined();

    // 开头是说明性的 notice,也是这个 run 的 userItemId;run 里没有用户消息
    const items = projection.turnItems.filter((item) => item.runId === auto.id);
    expect(items[0]).toMatchObject({
      id: auto.userItemId,
      type: "notice",
      message: { key: "run.agentInitiated" },
    });
    expect(items.some((item) => item.type === "user_message")).toBe(false);
    // 第一个 run 里没有混进续轮的文字
    expect(textOf(projection, projection.runs[0]!.id)).not.toContain("auto turn");
  });

  it("a plain prompt does not create an agent run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, (p) => p.runs.length === 1 && settled(p));
    await new Promise((resolve) => setTimeout(resolve, 1700));
    const projection = await waitForProjection(core, threadId, settled);
    expect(projection.runs).toHaveLength(1);
    expect(agentRuns(projection)).toHaveLength(0);
  });

  it("does not create an agent run while the thread already has an active run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hang"));
    const running = await waitForProjection(core, threadId, (p) =>
      p.runs.some((run) => run.status === "running"),
    );
    core.ingestor.agentTurnStarted(
      threadId,
      "stray-run",
      {
        agentId: running.runs[0]!.agentId!,
        support: { native: false, instructions: false, automatic: false },
      },
      { modelId: null, thinking: null },
    );
    const projection = await waitForProjection(core, threadId, () => true);
    expect(projection.runs).toHaveLength(1);
    expect(agentRuns(projection)).toHaveLength(0);
  });

  it("a message sent while the agent is working on its own is queued and starts afterwards", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "goal slow"));
    await waitForProjection(core, threadId, (p) =>
      agentRuns(p).some((run) => run.status === "running"),
    );
    core.sink.dispatch(messageCommand(threadId, "follow up"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) =>
        p.runs.length === 3 &&
        settled(p) &&
        p.turnItems.some(
          (item) => item.type === "assistant_message" && item.text.includes("follow up"),
        ),
      15_000,
    );
    expect(projection.runs.map((run) => [run.ordinal, run.status, run.origin ?? "user"])).toEqual([
      [1, "completed", "user"],
      [2, "completed", "agent"],
      [3, "completed", "user"],
    ]);
    // 排队的消息在自发回合收尾之后才开始
    expect(textOf(projection, projection.runs[1]!.id)).toContain("auto turn 2 part 11");
  });

  it("stopping the agent's own turn interrupts the run and ends the continuation", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "goal slow"));
    const running = await waitForProjection(core, threadId, (p) =>
      agentRuns(p).some((run) => run.status === "running"),
    );
    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: agentRuns(running)[0]!.id,
    });
    const projection = await waitForProjection(core, threadId, settled, 10_000);
    expect(agentRuns(projection)).toHaveLength(1);
    expect(agentRuns(projection)[0]!.status).toBe("interrupted");
    // 没有再续出新的回合
    await new Promise((resolve) => setTimeout(resolve, 1700));
    expect(
      (await waitForProjection(core, threadId, settled)).runs.filter(
        (run) => run.origin === "agent",
      ),
    ).toHaveLength(1);
  });
});
