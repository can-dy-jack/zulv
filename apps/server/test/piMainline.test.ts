import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import {
  createThread,
  ended,
  fakePiAdapter,
  id,
  messageCommand,
  runStatus,
  waitForProjection,
  singleAgent,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(options: Partial<Parameters<typeof startCore>[0]> = {}) {
  const core = startCore({ dbPath: ":memory:", agents: singleAgent(fakePiAdapter()), ...options });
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

describe("pi provider (fake pi --mode rpc)", () => {
  it("declares that it has no approvals", () => {
    expect(start().agents.list().agents[0]?.capabilities).toEqual({ approvals: false });
  });

  it("streams a reply and completes the run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hello pi");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.turnItems.map((i) => [i.type, i.status])).toEqual([
      ["user_message", "completed"],
      ["assistant_message", "completed"],
    ]);
    expect(projection.turnItems[1]!.text).toBe("echo: hello pi ");
    expect(projection.runtimeRequests).toEqual([]);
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

  it("runs tools directly (no approval) and shows them in the timeline", async () => {
    const core = start();
    const { threadId, cwd } = createThread(core);
    send(core, threadId, "use a tool");

    const projection = await waitForProjection(core, threadId, ended);

    const tool = projection.turnItems.find((i) => i.type === "tool_call");
    expect(tool).toMatchObject({
      status: "completed",
      text: `write ${join(cwd, "pi-created.txt")}`,
      tool: { kind: "edit", nativeId: "call_1" },
    });
    expect(projection.runtimeRequests).toEqual([]);
    expect(existsSync(join(cwd, "pi-created.txt"))).toBe(true);
  });

  it("marks a failing tool call as failed without failing the run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "use a toolfail");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.turnItems.find((i) => i.type === "tool_call")).toMatchObject({
      status: "failed",
    });
  });

  it("fails the run with the model's error message", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "make an error");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.runs[0]!.error).toBe("model exploded");
    expect(projection.turnItems.at(-1)).toMatchObject({ type: "error", text: "model exploded" });
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
  });

  it("cancels extension dialogs nobody can answer, so the turn does not hang", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "show ui");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.turnItems.at(-1)!.text).toBe("ui-cancelled");
  });

  it("interrupts a streaming run via abort and leaves nothing running", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, Array.from({ length: 200 }, (_, i) => `w${i}`).join(" "));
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
  });

  it("interrupts via the watchdog when pi ignores abort", async () => {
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
    expect(core.sessions.get(threadId)).toBeUndefined();
  });

  it("fails the run and settles items when pi dies mid-stream, then recovers on the next message", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const crashed = send(core, threadId, "crash now");
    const first = await waitForProjection(core, threadId, ended);
    expect(runStatus(first, crashed.runId)).toBe("failed");
    expect(first.turnItems.some((i) => i.status === "running")).toBe(false);

    const next = send(core, threadId, "again");
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, next.runId) === "completed",
    );
    // pi 没存下崩掉的那次会话,新会话带着此前的对话(包括崩之前说了一半的)继续
    expect(projection.turnItems.at(-1)!.text).toMatch(
      /^echo: Context handoff[\s\S]*User: crash now\n\nAssistant: echo: crash[\s\S]*User message:\nagain $/,
    );
  });

  it("throttles streaming updates", async () => {
    const core = start();
    const { threadId } = createThread(core);
    let updates = 0;
    core.bus.on(threadId, ({ event }) => {
      if (event.type === "turn-item.updated" && event.payload.type === "assistant_message")
        updates += 1;
    });
    send(core, threadId, "long");

    const projection = await waitForProjection(core, threadId, ended);

    expect(projection.turnItems[1]!.text).toBe("x".repeat(3000));
    expect(updates).toBeLessThan(300);
  });

  it("fails the run when pi cannot be started", async () => {
    const core = start({ agents: singleAgent(fakePiAdapter("/definitely/not/pi", [])) });
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hello");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.runs[0]!.error).toContain("Failed to start the provider");
  });
});
