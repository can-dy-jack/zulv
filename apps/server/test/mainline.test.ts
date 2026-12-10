import type { DomainEvent } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import {
  count,
  createThread,
  fakeAgentAdapter,
  id,
  messageCommand,
  waitForProjection,
  ended,
  runStatus,
  singleAgent,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(options: Partial<Parameters<typeof startCore>[0]> = {}) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter()),
    ...options,
  });
  // 这些用例等第一段文字出现就打断;按段落推送会把没写完的段落压住,所以固定成实时
  updateServerSettings(core.db, { responseStreaming: "realtime" });
  cores.push(core);
  return core;
}

const send = (core: Core, threadId: string, text: string) => {
  const command = messageCommand(threadId, text);
  core.sink.dispatch(command);
  return command;
};

describe("mainline (fake ACP agent)", () => {
  it("streams a reply into the timeline and completes the run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hello world");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.runs[0]).toMatchObject({ stopRequested: false, error: null });
    expect(projection.runs[0]!.startedAt).not.toBeNull();
    expect(projection.turnItems.map((i) => [i.type, i.status])).toEqual([
      ["user_message", "completed"],
      ["assistant_message", "completed"],
    ]);
    expect(projection.turnItems[1]!.text).toBe("echo: hello world ");
    expect(projection.turnItems.map((i) => i.ordinal)).toEqual([1, 2]);
  });

  it("splits reasoning and message into separate items", async () => {
    const core = start();
    const { threadId } = createThread(core);
    send(core, threadId, "think please");

    const projection = await waitForProjection(core, threadId, ended);

    expect(projection.turnItems.map((i) => [i.type, i.status])).toEqual([
      ["user_message", "completed"],
      ["reasoning", "completed"],
      ["assistant_message", "completed"],
    ]);
    expect(projection.turnItems[1]!.text).toBe("hmm let me see ");
  });

  it("throttles streaming updates", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const updates: DomainEvent[] = [];
    core.bus.on(threadId, ({ event }) => {
      if (event.type === "turn-item.updated" && event.payload.type === "assistant_message")
        updates.push(event);
    });
    send(core, threadId, "long");

    const projection = await waitForProjection(core, threadId, ended);

    expect(projection.turnItems[1]!.text).toBe("x".repeat(3000));
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.length).toBeLessThan(300);
  });

  it("fails the run with an error item when the agent cannot be started", async () => {
    const core = start({ agents: singleAgent(fakeAgentAdapter("/definitely/not/an/agent", [])) });
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hello");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.runs[0]!.error).toContain("Failed to start the provider");
    expect(projection.turnItems.at(-1)).toMatchObject({ type: "error", status: "failed" });
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
  });

  it("fails the run and settles every item when the agent dies mid-stream", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "crash now");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
    expect(projection.turnItems.at(-1)!.type).toBe("error");
    expect(core.sessions.get(threadId)).toBeUndefined();
  });

  it("resumes the agent session on the next message after a crash, and says so", async () => {
    const core = start();
    const { threadId } = createThread(core);
    send(core, threadId, "crash now");
    await waitForProjection(core, threadId, ended);

    const second = send(core, threadId, "again");
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, second.runId) === "completed",
    );

    expect(
      projection.turnItems.some(
        (i) => i.type === "notice" && i.text.includes("Resumed the previous provider session"),
      ),
    ).toBe(true);
    expect(projection.turnItems.at(-1)!.text).toBe("echo[resumed]: again ");
    expect(projection.turnItems.map((i) => i.ordinal)).toEqual(
      projection.turnItems.map((i) => i.ordinal).sort((a, b) => a - b),
    );
  });

  it("keeps the outbox clean after a normal run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    send(core, threadId, "hi");
    await waitForProjection(core, threadId, ended);
    await core.worker.stop();
    expect(count(core.db, "effect_outbox")).toBe(1);
    expect(core.db.prepare("SELECT status FROM effect_outbox").get()).toMatchObject({
      status: "succeeded",
    });
  });
});

describe("approvals and interruption", () => {
  it("shows an approval card and continues after approval", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "please write");

    const waiting = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "waiting",
    );
    const request = waiting.runtimeRequests[0]!;
    expect(request).toMatchObject({ status: "pending", title: "Write a.txt" });
    expect(waiting.turnItems.find((i) => i.type === "tool_call")).toMatchObject({
      status: "running",
    });

    core.sink.dispatch({
      type: "runtime-request.respond",
      commandId: id("cmd"),
      threadId,
      requestId: request.id,
      optionId: "allow",
    });
    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.runtimeRequests[0]).toMatchObject({
      status: "resolved",
      selectedOptionId: "allow",
    });
    expect(projection.turnItems.find((i) => i.type === "tool_call")).toMatchObject({
      status: "completed",
    });
  });

  it("fails the tool call when the request is rejected", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "please write");
    const waiting = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "waiting",
    );

    core.sink.dispatch({
      type: "runtime-request.respond",
      commandId: id("cmd"),
      threadId,
      requestId: waiting.runtimeRequests[0]!.id,
      optionId: "reject",
    });
    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.turnItems.find((i) => i.type === "tool_call")).toMatchObject({
      status: "failed",
    });
  });

  it("rejects responding to a request twice", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "please write");
    const waiting = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "waiting",
    );
    const respond = () =>
      core.sink.dispatch({
        type: "runtime-request.respond",
        commandId: id("cmd"),
        threadId,
        requestId: waiting.runtimeRequests[0]!.id,
        optionId: "allow",
      });
    respond();
    expect(respond).toThrow("Request is not pending.");
  });

  it("interrupts a streaming run and leaves nothing running", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, Array.from({ length: 200 }, (_, i) => `w${i}`).join(" "));
    await waitForProjection(core, threadId, (p) =>
      p.turnItems.some((i) => i.type === "assistant_message"),
    );

    const interrupt = {
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: command.runId,
    } as const;
    core.sink.dispatch(interrupt);
    const stopping = await waitForProjection(
      core,
      threadId,
      (p) => p.runs[0]!.stopRequested || ended(p),
    );
    expect(stopping.runs[0]!.stopRequested).toBe(true);
    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("interrupted");
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);

    const events = count(core.db, "events");
    core.sink.dispatch({ ...interrupt, commandId: id("cmd") });
    expect(count(core.db, "events")).toBe(events);
  });

  it("cancels the pending request when interrupted while waiting", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "please write");
    await waitForProjection(core, threadId, (p) => runStatus(p, command.runId) === "waiting");

    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: command.runId,
    });
    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("interrupted");
    expect(projection.runtimeRequests[0]!.status).toBe("cancelled");
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
  });

  it("interrupts immediately when the run has not reached the provider", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hello");
    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: command.runId,
    });

    const projection = await waitForProjection(core, threadId, ended);
    await core.worker.stop();

    expect(runStatus(projection, command.runId)).toBe("interrupted");
    expect(projection.turnItems.map((i) => i.type)).toEqual(["user_message"]);
    expect(core.sessions.get(threadId)).toBeUndefined();
    expect(core.db.prepare("SELECT status FROM effect_outbox").get()).toMatchObject({
      status: "cancelled",
    });
  });

  it("interrupts via the watchdog when the agent ignores session/cancel", async () => {
    const core = start({ interruptWatchdogMs: 150 });
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hang on");
    await waitForProjection(core, threadId, (p) =>
      p.turnItems.some((i) => i.type === "assistant_message"),
    );
    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: command.runId,
    });

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("interrupted");
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
    expect(core.sessions.get(threadId)).toBeUndefined();
  });
});

describe("queueing", () => {
  const runOf = (p: { runs: ReadonlyArray<{ id: string }> }, runId: string) =>
    p.runs.find((r) => r.id === runId) as
      | { status: string; queuedText?: string; startedAt: string | null }
      | undefined;

  it("queues a message sent during a run and starts it when the run ends, in timeline order", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const first = send(core, threadId, "first message");
    const second = send(core, threadId, "second message");

    const queued = await waitForProjection(core, threadId, () => true);
    expect(runOf(queued, second.runId)).toMatchObject({
      status: "queued",
      queuedText: "second message",
    });
    expect(queued.turnItems.filter((i) => i.type === "user_message")).toHaveLength(1);

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, second.runId) === "completed",
    );

    expect(runStatus(projection, first.runId)).toBe("completed");
    expect(projection.turnItems.map((i) => [i.type, i.runId === first.runId ? 1 : 2])).toEqual([
      ["user_message", 1],
      ["assistant_message", 1],
      ["user_message", 2],
      ["assistant_message", 2],
    ]);
    expect(projection.turnItems.map((i) => i.text).filter((t) => t.startsWith("echo"))).toEqual([
      "echo: first message ",
      "echo: second message ",
    ]);
    const ordinals = projection.turnItems.map((i) => i.ordinal);
    expect(ordinals).toEqual([...ordinals].sort((a, b) => a - b));
    expect(new Set(ordinals).size).toBe(ordinals.length);
    expect(runOf(projection, second.runId)).not.toHaveProperty("queuedText");
    expect(runOf(projection, second.runId)!.startedAt).not.toBeNull();
  });

  it("runs several queued messages one after another", async () => {
    const core = start();
    const { threadId } = createThread(core);
    send(core, threadId, "one");
    send(core, threadId, "two");
    const last = send(core, threadId, "three");

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, last.runId) === "completed",
    );

    expect(
      projection.turnItems.filter((i) => i.type === "assistant_message").map((i) => i.text),
    ).toEqual(["echo: one ", "echo: two ", "echo: three "]);
    expect(projection.runs.map((r) => r.status)).toEqual(["completed", "completed", "completed"]);
  });

  it("cancels a queued message so it never reaches the agent", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const first = send(core, threadId, "first");
    const second = send(core, threadId, "second");
    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: second.runId,
    });

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, first.runId)).toBe("completed");
    expect(runStatus(projection, second.runId)).toBe("cancelled");
    expect(runOf(projection, second.runId)).not.toHaveProperty("queuedText");
    expect(projection.turnItems.map((i) => i.text)).not.toContain("second");
    expect(projection.turnItems.filter((i) => i.type === "assistant_message")).toHaveLength(1);
  });

  it("starts the next queued message after the active run is interrupted", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const first = send(core, threadId, Array.from({ length: 200 }, (_, i) => `w${i}`).join(" "));
    const second = send(core, threadId, "after the stop");
    await waitForProjection(core, threadId, (p) =>
      p.turnItems.some((i) => i.type === "assistant_message"),
    );

    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: first.runId,
    });
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, second.runId) === "completed",
    );

    expect(runStatus(projection, first.runId)).toBe("interrupted");
    expect(projection.turnItems.at(-1)!.text).toBe("echo: after the stop ");
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
  });

  it("interrupting a run that has not reached the provider starts the next queued one", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const first = send(core, threadId, "first");
    const second = send(core, threadId, "second");
    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: first.runId,
    });

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, second.runId) === "completed",
    );

    expect(runStatus(projection, first.runId)).toBe("interrupted");
    // 第一条从未到达 agent;第二条在新会话里运行,所以有"新会话"的说明,第一条作为上下文交给它
    expect(projection.turnItems.map((i) => i.text)).toEqual([
      "first",
      "second",
      "Started a new provider session and handed it the earlier conversation as context.",
      expect.stringMatching(/^echo: Context handoff[\s\S]*User: first\n\nUser message:\nsecond $/),
    ]);
  });

  it("keeps the queue moving when a run fails", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const crashing = send(core, threadId, "crash now");
    const next = send(core, threadId, "still here");

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, next.runId) === "completed",
    );

    expect(runStatus(projection, crashing.runId)).toBe("failed");
    expect(projection.turnItems.at(-1)!.text).toBe("echo[resumed]: still here ");
  });
});
