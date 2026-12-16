import type { DomainEvent, ResponseStreaming } from "@zulv/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openDatabase } from "../persistence/db.ts";
import { getToolDetail } from "../orchestration/projection.ts";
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
