import type { Command } from "@zulv/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createCore, createThread, id, messageCommand } from "../../test/helpers.ts";
import { loadProjection } from "../orchestration/projection.ts";
import { createIngestor } from "./ingestor.ts";

const FALLBACK = { native: false, instructions: false, automatic: false };
const NATIVE = { native: true, instructions: true, automatic: true };

function setup(options: { autoCompactPercent?: number; contextWindow?: number | null } = {}) {
  const core = createCore();
  const ingestor = createIngestor({
    db: core.db,
    sink: core.sink,
    autoCompactPercent: () => options.autoCompactPercent ?? 0,
    contextWindowOf: () => (options.contextWindow === undefined ? 100_000 : options.contextWindow),
  });
  const { threadId } = createThread(core);
  const projection = () => loadProjection(core.db, threadId)!;
  const effects = () =>
    (
      core.db.prepare("SELECT effect_type FROM effect_outbox ORDER BY rowid").all() as Array<{
        effect_type: string;
      }>
    ).map((row) => row.effect_type);
  /** 发一条消息并让它的回合跑完(agent 回一句话)。 */
  const turn = (reply: string, support = FALLBACK) => {
    const command = messageCommand(threadId, "do it");
    core.sink.dispatch(command);
    ingestor.beginRun(threadId, command.runId, { agentId: "a", support });
    ingestor.handle(threadId, {
      type: "item.delta",
      runId: command.runId,
      nativeKey: "a:1",
      itemType: "assistant_message",
      text: reply,
    });
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: command.runId,
      status: "completed",
      error: null,
    });
    return command.runId;
  };
  const compact = (instructions?: string) => {
    const command: Extract<Command, { type: "thread.compact" }> = {
      type: "thread.compact",
      commandId: id("cmd"),
      threadId,
      runId: id("run"),
      itemId: id("item"),
      ...(instructions === undefined ? {} : { instructions }),
    };
    core.sink.dispatch(command);
    return command;
  };
  return { core, ingestor, threadId, projection, effects, turn, compact };
}

describe("compaction runs", () => {
  it("fallback: the reply becomes the summary, then the session is reset and the usage cleared", () => {
    const { ingestor, threadId, projection, effects, turn, compact } = setup();
    turn("done");
    expect(projection().thread.context).toMatchObject({ estimated: true, size: 100_000 });
    const command = compact("keep the plan");
    expect(projection().runs.at(-1)).toMatchObject({
      kind: "compact",
      compactInstructions: "keep the plan",
    });
    ingestor.beginRun(threadId, command.runId, { agentId: "a", support: FALLBACK });
    ingestor.handle(threadId, {
      type: "item.delta",
      runId: command.runId,
      nativeKey: "a:1",
      itemType: "assistant_message",
      text: "## Summary\nAll done.",
    });
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: command.runId,
      status: "completed",
      error: null,
    });
    const items = projection().turnItems;
    expect(items.filter((item) => item.runId === command.runId)).toMatchObject([
      {
        id: command.itemId,
        type: "compaction",
        status: "completed",
        text: "## Summary\nAll done.",
        compaction: { trigger: "manual", mode: "fallback" },
      },
    ]);
    expect(effects()).toContain("provider-session.reset");
    expect(projection().thread.context).toBeUndefined();
  });

  it("fallback without a summary fails and keeps the session", () => {
    const { ingestor, threadId, projection, effects, turn, compact } = setup();
    turn("done");
    const command = compact();
    ingestor.beginRun(threadId, command.runId, { agentId: "a", support: FALLBACK });
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: command.runId,
      status: "completed",
      error: null,
    });
    expect(projection().turnItems.at(-1)).toMatchObject({ type: "compaction", status: "failed" });
    expect(effects()).not.toContain("provider-session.reset");
  });

  it("native: the agent's compaction updates the run's own item", () => {
    const { ingestor, threadId, projection, effects, turn, compact } = setup();
    turn("done", NATIVE);
    const command = compact();
    ingestor.beginRun(threadId, command.runId, { agentId: "a", support: NATIVE });
    expect(projection().turnItems.at(-1)?.compaction?.mode).toBe("native");
    for (const status of ["running", "completed"] as const)
      ingestor.handle(threadId, {
        type: "compaction.updated",
        runId: command.runId,
        nativeKey: "c:x",
        status,
        trigger: "manual",
        ...(status === "completed"
          ? { summary: "kept", tokensBefore: 150_000, tokensAfter: 30_000 }
          : {}),
      });
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: command.runId,
      status: "completed",
      error: null,
    });
    const own = projection().turnItems.filter((item) => item.runId === command.runId);
    expect(own).toMatchObject([
      {
        id: command.itemId,
        status: "completed",
        text: "kept",
        compaction: { mode: "native", tokensBefore: 150_000, tokensAfter: 30_000 },
      },
    ]);
    expect(effects()).not.toContain("provider-session.reset");
  });

  it("records the agent's own automatic compaction inside a normal turn", () => {
    const { core, ingestor, threadId, projection } = setup();
    const command = messageCommand(threadId);
    core.sink.dispatch(command);
    ingestor.beginRun(threadId, command.runId, { agentId: "a", support: NATIVE });
    ingestor.handle(threadId, {
      type: "compaction.updated",
      runId: command.runId,
      nativeKey: "c:1",
      status: "completed",
      trigger: "auto",
    });
    expect(projection().turnItems.at(-1)).toMatchObject({
      type: "compaction",
      runId: command.runId,
      compaction: { trigger: "auto", mode: "native" },
    });
  });
});

describe("context usage", () => {
  afterEach(() => vi.useRealTimers());

  it("writes the reported usage at most every few seconds, and always when the turn ends", () => {
    vi.useFakeTimers();
    const { core, ingestor, threadId, projection } = setup();
    const command = messageCommand(threadId);
    core.sink.dispatch(command);
    ingestor.beginRun(threadId, command.runId, { agentId: "a", support: NATIVE });
    ingestor.context(threadId, "a", { used: 1000, size: 200_000 }, NATIVE);
    expect(projection().thread.context).toMatchObject({ used: 1000, size: 200_000 });
    ingestor.context(threadId, "a", { used: 2000, size: 200_000 }, NATIVE);
    expect(projection().thread.context?.used).toBe(1000);
    ingestor.context(threadId, "a", { used: 3000, size: null }, NATIVE);
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: command.runId,
      status: "completed",
      error: null,
    });
    // 窗口没报:按模型能力补上;报过用量的 agent 不再估算
    expect(projection().thread.context).toMatchObject({
      used: 3000,
      size: 100_000,
      nativeCompaction: true,
      autoCompacts: true,
    });
    expect(projection().thread.context?.estimated).toBeUndefined();
  });

  it("ignores usage from an agent the thread no longer uses", () => {
    const { core, ingestor, threadId, projection } = setup();
    core.sink.dispatch({
      type: "thread.setAgent",
      commandId: id("cmd"),
      threadId,
      agentId: "b",
    });
    ingestor.context(threadId, "a", { used: 1000, size: 200_000 }, NATIVE);
    expect(projection().thread.context).toBeUndefined();
  });

  it("compacts automatically past the threshold before the queued messages, only for agents that do not", () => {
    const { core, ingestor, threadId, projection } = setup({ autoCompactPercent: 85 });
    const first = messageCommand(threadId);
    core.sink.dispatch(first);
    ingestor.beginRun(threadId, first.runId, { agentId: "a", support: FALLBACK });
    const queued = messageCommand(threadId, "next");
    core.sink.dispatch(queued);
    ingestor.context(threadId, "a", { used: 90_000, size: 100_000 }, FALLBACK);
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: first.runId,
      status: "completed",
      error: null,
    });
    const runs = projection().runs;
    const auto = runs.find((run) => run.kind === "compact");
    expect(auto).toMatchObject({ status: "starting", compactTrigger: "auto" });
    expect(runs.find((run) => run.id === queued.runId)?.status).toBe("queued");
    expect(projection().turnItems.at(-1)).toMatchObject({
      type: "compaction",
      compaction: { trigger: "auto" },
    });
  });

  it("does not compact automatically for agents that compact themselves", () => {
    const { core, ingestor, threadId, projection } = setup({ autoCompactPercent: 85 });
    const first = messageCommand(threadId);
    core.sink.dispatch(first);
    ingestor.beginRun(threadId, first.runId, { agentId: "a", support: NATIVE });
    ingestor.context(threadId, "a", { used: 99_000, size: 100_000 }, NATIVE);
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: first.runId,
      status: "completed",
      error: null,
    });
    expect(projection().runs.some((run) => run.kind === "compact")).toBe(false);
  });
});
