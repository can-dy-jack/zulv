import type { ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { loadProjection } from "../src/orchestration/projection.ts";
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

function start(...args: string[]) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...args])),
  });
  cores.push(core);
  return core;
}

const settled = (p: ThreadProjection) =>
  p.runs.every((run) => !["starting", "running", "waiting", "queued"].includes(run.status));

/** 发一条消息,等到 `match` 挑中的 run 在跑并且有回复了再点停止,返回停完的投影。 */
async function sendAndStop(
  core: Core,
  text: string,
  match: (run: ThreadProjection["runs"][number]) => boolean = () => true,
) {
  const { threadId } = createThread(core);
  core.sink.dispatch(messageCommand(threadId, text));
  const running = await waitForProjection(core, threadId, (p) =>
    p.runs.some(
      (run) =>
        run.status === "running" &&
        match(run) &&
        p.turnItems.some((item) => item.runId === run.id && item.type === "assistant_message"),
    ),
  );
  core.sink.dispatch({
    type: "run.interrupt",
    commandId: id("cmd"),
    threadId,
    runId: running.runs.find((run) => run.status === "running")!.id,
  });
  return waitForProjection(core, threadId, settled, 10_000);
}

/** 假 agent 每 20ms 回显一个词:词多就停得着。 */
const OBJECTIVE = Array.from({ length: 200 }, () => "keep").join(" ");

const started = (objective: string) => ({ key: "run.goalStarted", params: { objective } });
const paused = (objective: string) => ({ key: "run.goalPausedNamed", params: { objective } });

const notices = (p: ThreadProjection) =>
  p.turnItems.flatMap((item) => (item.message?.key.startsWith("run.goal") ? [item.message] : []));
const replies = (p: ThreadProjection) =>
  p.turnItems
    .filter((item) => item.type === "assistant_message")
    .map((item) => item.text)
    .join("");

describe("stopping a run that pursues a goal", () => {
  it("claude: pauses the goal by clearing it on the agent and keeps the agent's own reply out of the conversation", async () => {
    const core = start("--goal=claude");
    const projection = await sendAndStop(core, `/goal ${OBJECTIVE}`);
    expect(projection.runs.map((run) => run.status)).toEqual(["interrupted"]);
    expect(notices(projection)).toEqual([started(OBJECTIVE), paused(OBJECTIVE)]);
    expect(replies(projection)).not.toContain("Goal clear");
    expect(projection.runs[0]!.goal).toEqual({ objective: OBJECTIVE });
  });

  it("codex: pauses the goal when an autonomous continuation is stopped", async () => {
    const core = start("--autonomous", "--goal=codex");
    const projection = await sendAndStop(core, "/goal slow", (run) => run.origin === "agent");
    expect(projection.runs.at(-1)!.status).toBe("interrupted");
    // 续跑的回合不再报一次"开始"
    expect(notices(projection)).toEqual([started("slow"), paused("slow")]);
    expect(replies(projection)).not.toContain("Goal pause");
    expect(projection.runs.at(-1)!.goal).toEqual({ objective: "slow", resume: "/goal resume" });
  });

  it("records the goal as soon as the run is created", () => {
    const core = start("--goal=claude");
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, `/goal ${OBJECTIVE}`));
    expect(loadProjection(core.db, threadId)!.runs[0]).toMatchObject({
      status: "starting",
      goal: { objective: OBJECTIVE },
    });
  });

  it("drops the goal when the user cancels it, while running", async () => {
    const core = start("--goal=claude");
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, `/goal ${OBJECTIVE}`));
    const running = await waitForProjection(core, threadId, (p) =>
      p.turnItems.some((item) => item.type === "assistant_message"),
    );
    core.sink.dispatch({
      type: "run.dropGoal",
      commandId: id("cmd"),
      threadId,
      runId: running.runs[0]!.id,
    });
    const projection = await waitForProjection(core, threadId, settled, 10_000);
    expect(projection.runs[0]!.status).toBe("interrupted");
    expect(projection.runs[0]!.goal).toEqual({ objective: OBJECTIVE, dropped: true });
    expect(notices(projection)).toEqual([
      started(OBJECTIVE),
      { key: "run.goalClearedNamed", params: { objective: OBJECTIVE } },
    ]);
  });

  it("codex: resuming keeps the objective", async () => {
    const core = start("--autonomous", "--goal=codex");
    const stopped = await sendAndStop(core, "/goal slow", (run) => run.origin === "agent");
    const threadId = stopped.thread.id;
    core.sink.dispatch(messageCommand(threadId, "/goal resume"));
    const running = await waitForProjection(core, threadId, (p) =>
      notices(p).some((notice) => notice.key === "run.goalResumed"),
    );
    expect(running.runs[2]!.goal).toEqual({ objective: "slow" });
    expect(notices(running).at(-1)).toEqual({
      key: "run.goalResumed",
      params: { objective: "slow" },
    });
  });

  it("says which goal was cancelled when a paused one is dropped", async () => {
    const core = start("--goal=claude");
    const stopped = await sendAndStop(core, `/goal ${OBJECTIVE}`);
    const threadId = stopped.thread.id;
    core.sink.dispatch({
      type: "run.dropGoal",
      commandId: id("cmd"),
      threadId,
      runId: stopped.runs[0]!.id,
    });
    const projection = loadProjection(core.db, threadId)!;
    expect(notices(projection).at(-1)).toEqual({
      key: "run.goalClearedNamed",
      params: { objective: OBJECTIVE },
    });
    expect(projection.turnItems.at(-1)!.message?.key).toBe("run.goalClearedNamed");
  });

  it("codex: keeps a steered /goal queued so that it runs as a command", async () => {
    const core = start("--steering", "--goal=codex");
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, OBJECTIVE));
    await waitForProjection(core, threadId, (p) => p.runs[0]?.steerable === true);
    core.sink.dispatch({ ...messageCommand(threadId, "/goal ship it"), steer: true });
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => p.runs.length === 2 && settled(p),
      15_000,
    );
    expect(projection.runs.map((run) => [run.status, run.steeredInto])).toEqual([
      ["completed", undefined],
      ["completed", undefined],
    ]);
  }, 20_000);

  it("says so when the goal could not be stopped", async () => {
    const core = start("--goal=claude", "--goal-fail");
    const projection = await sendAndStop(core, `/goal ${OBJECTIVE}`);
    expect(projection.runs.map((run) => run.status)).toEqual(["interrupted"]);
    expect(notices(projection)).toEqual([started(OBJECTIVE), { key: "run.goalStopFailed" }]);
  });

  it("leaves the goal alone when the stopped turn is an ordinary one", async () => {
    const core = start("--goal=claude");
    const projection = await sendAndStop(core, OBJECTIVE);
    expect(projection.runs.map((run) => run.status)).toEqual(["interrupted"]);
    expect(notices(projection)).toEqual([]);
  });
});
