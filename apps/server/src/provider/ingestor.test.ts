import type { DomainEvent, ResponseStreaming } from "@zulv/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openDatabase } from "../db.ts";
import type { Sink } from "../sink.ts";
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
  const ingestor = createIngestor({ db: openDatabase(":memory:"), sink, streaming: () => mode });
  ingestor.beginRun("t", "r");
  const delta = (text: string) =>
    ingestor.handle("t", {
      type: "item.delta",
      runId: "r",
      nativeKey: "a",
      itemType: "assistant_message",
      text,
    });
  return { written, delta, ingestor };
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
