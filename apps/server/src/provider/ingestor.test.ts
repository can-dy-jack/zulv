import type { DomainEvent, ResponseStreaming } from "@zulv/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openDatabase } from "../persistence/db.ts";
import { getToolDetail, loadProjection } from "../orchestration/projection.ts";
import { createCore, createThread, messageCommand } from "../../test/helpers.ts";
import type { Sink } from "../orchestration/sink.ts";
import { createIngestor } from "./ingestor.ts";

const texts = (events: DomainEvent[]) =>
  events.flatMap((event) => (event.type === "turn-item.updated" ? [event.payload.text] : []));

function setup(mode: ResponseStreaming) {
  const written: DomainEvent[] = [];
  const sink = {
    writeIfRunActive: (_thread: string, _run: string, build: () => { events: DomainEvent[] }) => {
      written.push(...build().events);
      return true;
    },
  } as unknown as Sink;
  const db = openDatabase(":memory:");
  const ingestor = createIngestor({ db, sink, streaming: () => mode });
  ingestor.beginRun("t", "r");
  const delta = (text: string) =>
    ingestor.handle("t", {
      type: "item.delta",
      runId: "r",
      nativeKey: "a",
      itemType: "assistant_message",
      text,
    });
  return { written, delta, ingestor, db };
}

describe("ingestor text streaming", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("realtime pushes every coalesced snapshot", () => {
    const { written, delta } = setup("realtime");
    delta("Hello wor");
    vi.advanceTimersByTime(50);
    delta("ld");
    vi.advanceTimersByTime(50);
    expect(texts(written)).toEqual(["Hello wor", "Hello world"]);
  });

  it("paragraph pushes only finished blocks, at most every 400ms, and everything once idle", () => {
    const { written, delta } = setup("paragraph");
    delta("Hello wor");
    vi.advanceTimersByTime(100);
    expect(texts(written)).toEqual([]);

    delta("ld\n\nSecond para");
    vi.advanceTimersByTime(100);
    expect(texts(written)).toEqual(["Hello world\n\n"]);

    delta("graph\n\nThird");
    vi.advanceTimersByTime(100);
    expect(texts(written)).toEqual(["Hello world\n\n"]);
    vi.advanceTimersByTime(400);
    expect(texts(written)).toEqual(["Hello world\n\n", "Hello world\n\nSecond paragraph\n\n"]);

    vi.advanceTimersByTime(1000);
    expect(texts(written).at(-1)).toBe("Hello world\n\nSecond paragraph\n\nThird");
  });

  it("paragraph delivers the whole text when the item completes", () => {
    const { written, delta, ingestor } = setup("paragraph");
    delta("A\n\nB");
    vi.advanceTimersByTime(100);
    ingestor.handle("t", {
      type: "item.updated",
      runId: "r",
      nativeKey: "a",
      item: { type: "assistant_message", status: "completed", text: "A\n\nB", tool: null },
    });
    expect(texts(written).at(-1)).toBe("A\n\nB");
  });
});

describe("ingestor tool details", () => {
  const tool = (detail?: {
    input?: string;
    outputs: Array<
      | { type: "text"; text: string }
      | { type: "diff"; path: string; oldText: string | null; newText: string }
    >;
  }) => ({
    type: "item.updated" as const,
    runId: "r",
    nativeKey: "t:1",
    item: {
      type: "tool_call" as const,
      status: "running" as const,
      text: "Edit a.ts",
      tool: { kind: "edit", nativeId: "1" },
      ...(detail === undefined ? {} : { detail }),
    },
  });
  const items = (events: DomainEvent[]) =>
    events.flatMap((event) => (event.type === "turn-item.updated" ? [event.payload] : []));

  it("详情单独存;条目里只带摘要,之后没给详情的更新沿用之前的摘要", () => {
    const { written, ingestor, db } = setup("realtime");
    ingestor.handle(
      "t",
      tool({ outputs: [{ type: "diff", path: "a.ts", oldText: "1\n2", newText: "1\n3\n4" }] }),
    );
    const first = items(written).at(-1)!;
    expect(first.tool).toEqual({
      kind: "edit",
      nativeId: "1",
      detail: { additions: 2, deletions: 1 },
    });
    expect(JSON.stringify(first)).not.toContain("patch");
    expect(getToolDetail(db, "t", first.id)?.blocks[0]).toMatchObject({
      type: "diff",
      path: "a.ts",
      additions: 2,
    });
    // 别的线程取不到
    expect(getToolDetail(db, "other", first.id)).toBeNull();

    ingestor.handle("t", tool());
    expect(items(written).at(-1)!.tool?.detail).toEqual({ additions: 2, deletions: 1 });
  });

  it("没有输入输出的工具调用没有详情", () => {
    const { written, ingestor, db } = setup("realtime");
    ingestor.handle("t", tool({ outputs: [] }));
    const item = items(written).at(-1)!;
    expect(item.tool).toEqual({ kind: "edit", nativeId: "1" });
    expect(getToolDetail(db, "t", item.id)).toBeNull();
  });

  it("子 agent 的标记原样带进条目", () => {
    const { written, ingestor } = setup("realtime");
    const event = tool();
    ingestor.handle("t", {
      ...event,
      item: {
        ...event.item,
        tool: { kind: "think", nativeId: "1", subagent: true, parentId: "0" },
      },
    });
    expect(items(written).at(-1)!.tool).toEqual({
      kind: "think",
      nativeId: "1",
      subagent: true,
      parentId: "0",
    });
  });
});

describe("ingestor steering", () => {
  it("folds a landed steer into the running turn after the text so far", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const first = messageCommand(threadId, "first");
    const second = messageCommand(threadId, "second");
    core.sink.dispatch(first);
    core.sink.dispatch(second);
    const ingestor = createIngestor({ db: core.db, sink: core.sink });
    ingestor.beginRun(threadId, first.runId);
    ingestor.handle(threadId, {
      type: "item.delta",
      runId: first.runId,
      nativeKey: "a:1",
      itemType: "assistant_message",
      text: "before",
    });
    ingestor.handle(threadId, { type: "turn.steered", runId: first.runId, steerId: second.runId });
    // 已经并进去的再来一次:不重复
    ingestor.handle(threadId, { type: "turn.steered", runId: first.runId, steerId: second.runId });
    ingestor.handle(threadId, {
      type: "item.delta",
      runId: first.runId,
      nativeKey: "a:2",
      itemType: "assistant_message",
      text: "after",
    });
    ingestor.handle(threadId, {
      type: "turn.terminal",
      runId: first.runId,
      status: "completed",
      error: null,
    });
    const projection = loadProjection(core.db, threadId)!;
    expect(
      projection.turnItems.map((item) => [item.runId, item.type, item.text, item.status]),
    ).toEqual([
      [first.runId, "user_message", "first", "completed"],
      [first.runId, "assistant_message", "before", "completed"],
      [first.runId, "user_message", "second", "completed"],
      [first.runId, "assistant_message", "after", "completed"],
    ]);
    expect(projection.turnItems[2]!.id).toBe(second.itemId);
    expect(projection.runs.find((run) => run.id === second.runId)).toMatchObject({
      status: "cancelled",
      steeredInto: first.runId,
    });
    expect(projection.runs.find((run) => run.id === second.runId)?.queuedText).toBeUndefined();
    ingestor.dispose();
  });
});

describe("ingestor withdrawn requests", () => {
  it("closes a withdrawn background question even after its run ended, and it never keeps the run waiting", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "ask");
    core.sink.dispatch(command);
    const runId = command.runId;
    const ingestor = createIngestor({ db: core.db, sink: core.sink });
    ingestor.beginRun(threadId, runId);
    const open = (nativeKey: string, background?: true) =>
      ingestor.handle(threadId, {
        type: "request.opened",
        runId,
        nativeKey,
        title: "Question",
        options: [{ optionId: "submit", name: "Submit", kind: "allow_once" }],
        ...(background === undefined ? {} : { background }),
      });
    const projection = () => loadProjection(core.db, threadId)!;
    const statusOf = (nativeKey: string) =>
      projection().runtimeRequests.find((request) => request.id === `${runId}:${nativeKey}`)
        ?.status;
    open("q:1", true);
    open("p:2");
    expect(projection().runs[0]!.status).toBe("waiting");
    // 撤回挡回合的审批:还开着的只有不挡回合的提问,回合不再等待
    ingestor.handle(threadId, { type: "request.closed", runId, nativeKey: "p:2" });
    expect(statusOf("p:2")).toBe("cancelled");
    expect(projection().runs[0]!.status).toBe("running");
    ingestor.handle(threadId, { type: "turn.terminal", runId, status: "completed", error: null });
    expect(statusOf("q:1")).toBe("pending");
    ingestor.handle(threadId, {
      type: "request.closed",
      runId,
      nativeKey: "q:1",
      background: true,
    });
    expect(statusOf("q:1")).toBe("cancelled");
    expect(projection().runs[0]!.status).toBe("completed");
    ingestor.dispose();
  });
});

describe("ingestor model changes", () => {
  it("follows the agent's own model / thinking change only for settings the thread chose", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const ingestor = createIngestor({ db: core.db, sink: core.sink });
    const thread = () => loadProjection(core.db, threadId)!.thread;
    // 线程都用 agent 默认的:不替它定
    ingestor.modelChanged(threadId, "omp", {
      type: "model.changed",
      modelId: "p/plan",
      thinkingLevel: "high",
    });
    expect(thread().modelId).toBeUndefined();
    expect(thread().thinkingLevel).toBeUndefined();

    core.sink.dispatch({ type: "thread.setModel", commandId: "c1", threadId, modelId: "p/main" });
    core.sink.dispatch({
      type: "thread.setThinkingLevel",
      commandId: "c2",
      threadId,
      thinkingLevel: "low",
    });
    ingestor.modelChanged(threadId, "omp", {
      type: "model.changed",
      modelId: "p/plan",
      thinkingLevel: "high",
    });
    expect(thread()).toMatchObject({ modelId: "p/plan", thinkingLevel: "high" });
    ingestor.modelChanged(threadId, "omp", { type: "model.changed", modelId: "p/main" });
    expect(thread()).toMatchObject({ modelId: "p/main", thinkingLevel: "high" });

    // 线程已经换了别的 agent:旧会话报的丢掉
    core.sink.dispatch({ type: "thread.setAgent", commandId: "c3", threadId, agentId: "claude" });
    const before = thread();
    ingestor.modelChanged(threadId, "omp", { type: "model.changed", modelId: "p/other" });
    expect(thread().modelId).toBe(before.modelId);
    ingestor.dispose();
  });
});

describe("ingestor retries", () => {
  it("leaves the cap out of the message when the agent reports none", () => {
    const { written, ingestor } = setup("realtime");
    const retry = (status: "waiting" | "failed", maxAttempts?: number) =>
      ingestor.handle("t", {
        type: "retry.updated",
        runId: "r",
        nativeKey: `k:${maxAttempts ?? "none"}`,
        status,
        attempt: 2,
        ...(maxAttempts === undefined ? {} : { maxAttempts }),
        ...(status === "waiting" ? { delayMs: 3000 } : {}),
        error: "Overloaded",
      });
    retry("waiting");
    retry("failed");
    retry("waiting", 5);
    retry("failed", 5);
    const messages = written.flatMap((event) =>
      event.type === "turn-item.updated" && event.payload.message !== undefined
        ? [event.payload.message]
        : [],
    );
    expect(messages).toEqual([
      {
        key: "run.retryingUncapped",
        params: { error: "Overloaded", attempt: "2", seconds: "3" },
      },
      { key: "run.retryFailedUncapped", params: { error: "Overloaded", attempt: "2" } },
      {
        key: "run.retrying",
        params: { error: "Overloaded", attempt: "2", max: "5", seconds: "3" },
      },
      { key: "run.retryFailed", params: { error: "Overloaded", attempt: "2", max: "5" } },
    ]);
    ingestor.dispose();
  });
});
