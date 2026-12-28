import type { RuntimeMode, ThreadProjection } from "@zulv/contracts";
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

function start(flags: string[] = []) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...flags])),
  });
  cores.push(core);
  return core;
}

const setPlanMode = (core: Core, threadId: string, planMode: boolean) =>
  core.sink.dispatch({ type: "thread.setPlanMode", commandId: id("cmd"), threadId, planMode });
const setRuntimeMode = (core: Core, threadId: string, runtimeMode: RuntimeMode) =>
  core.sink.dispatch({
    type: "thread.setRuntimeMode",
    commandId: id("cmd"),
    threadId,
    runtimeMode,
  });
const respond = (core: Core, projection: ThreadProjection, optionId: string) =>
  core.sink.dispatch({
    type: "runtime-request.respond",
    commandId: id("cmd"),
    threadId: projection.thread.id,
    requestId: projection.runtimeRequests.find((request) => request.status === "pending")!.id,
    optionId,
  });

const settled = (count: number) => (p: ThreadProjection) =>
  p.runs.length === count &&
  p.runs.every((run) => !["starting", "running", "waiting", "queued"].includes(run.status));
const waiting = (p: ThreadProjection) => p.runs.some((run) => run.status === "waiting");
const replies = (p: ThreadProjection) =>
  p.turnItems.filter((item) => item.type === "assistant_message").map((item) => item.text);
const notices = (p: ThreadProjection) =>
  p.turnItems.flatMap((item) => (item.type === "notice" ? [item.message?.key] : []));

describe("plan mode (fake ACP agent)", () => {
  it("puts the agent in plan mode; approving its plan turns plan mode off and syncs the permission mode", async () => {
    const core = start(["--plan"]);
    const { threadId } = createThread(core);
    setRuntimeMode(core, threadId, "approval-required");
    setPlanMode(core, threadId, true);
    core.sink.dispatch(messageCommand(threadId, "design a cache"));
    let projection = await waitForProjection(core, threadId, waiting);
    expect(projection.thread.planMode).toBe(true);
    expect(replies(projection).at(-1)).toContain("echo<mode:plan>:");
    const request = projection.runtimeRequests[0]!;
    expect(request.plan).toBe("# Fake plan\n\n1. Read the code\n2. Change it");
    // switch_mode 在任何权限档下都不自动批准
    expect(request.status).toBe("pending");
    expect(projection.turnItems.find((item) => item.type === "tool_call")).toMatchObject({
      proposedPlan: "# Fake plan\n\n1. Read the code\n2. Change it",
    });

    respond(core, projection, "exit-plan-accept-edits");
    projection = await waitForProjection(
      core,
      threadId,
      (p) => settled(1)(p) && p.thread.planMode === false,
    );
    expect(projection.thread.runtimeMode).toBe("auto-accept-edits");
    expect(notices(projection)).toContain("session.planExitedMode");
    // 批准后线程的开关关了,这一轮仍记着是在计划模式里开始的
    expect(projection.runs[0]!.planMode).toBe(true);

    // 下一回合在 agent 自己的 acceptEdits 里继续,不会被切回 plan
    core.sink.dispatch(messageCommand(threadId, "go"));
    projection = await waitForProjection(core, threadId, settled(2));
    expect(replies(projection).at(-1)).toContain("echo<mode:acceptEdits>:");
    expect(projection.runs[1]!.planMode).toBeUndefined();
  });

  it("rejecting the plan keeps planning", async () => {
    const core = start(["--plan"]);
    const { threadId } = createThread(core);
    setPlanMode(core, threadId, true);
    core.sink.dispatch(messageCommand(threadId, "design"));
    let projection = await waitForProjection(core, threadId, waiting);
    respond(core, projection, "reject");
    projection = await waitForProjection(core, threadId, settled(1));
    expect(projection.thread.planMode).toBe(true);
    expect(projection.turnItems.find((item) => item.type === "tool_call")).toMatchObject({
      status: "failed",
    });
  });

  it("turning plan mode off by hand moves the agent back to the permission mode", async () => {
    const core = start(["--plan"]);
    const { threadId } = createThread(core);
    setRuntimeMode(core, threadId, "full-access");
    setPlanMode(core, threadId, true);
    core.sink.dispatch(messageCommand(threadId, "noexit please"));
    let projection = await waitForProjection(core, threadId, settled(1));
    expect(replies(projection).at(-1)).toContain("echo<mode:plan>:");
    expect(projection.runtimeRequests).toEqual([]);

    setPlanMode(core, threadId, false);
    core.sink.dispatch(messageCommand(threadId, "implement"));
    projection = await waitForProjection(core, threadId, settled(2));
    expect(replies(projection).at(-1)).toContain("echo<mode:bypassPermissions>:");
    expect(projection.thread.planMode).toBe(false);
    expect(projection.runs.map((run) => run.planMode)).toEqual([true, undefined]);
  });

  it("turns plan mode off with a notice when the provider has none", async () => {
    const core = start();
    const { threadId } = createThread(core);
    setPlanMode(core, threadId, true);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => settled(1)(p) && p.thread.planMode === false,
    );
    expect(notices(projection)).toContain("run.planModeUnsupported");
    expect(projection.runs[0]).toMatchObject({ status: "completed" });
    expect(projection.runs[0]!.planMode).toBeUndefined();
  });

  it("keeps one checklist per turn, replaced as the agent updates it", async () => {
    const core = start(["--plan-entries"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "work"));
    const projection = await waitForProjection(core, threadId, settled(1));
    const plans = projection.turnItems.filter((item) => item.type === "plan");
    expect(plans).toHaveLength(1);
    expect(plans[0]!.plan?.entries.map((entry) => entry.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(plans[0]!.plan?.entries[0]).toMatchObject({
      content: "Read the code",
      priority: "high",
    });
    expect(plans[0]!.text).toBe("Read the code\nChange it\nRun the tests");
  });
});
