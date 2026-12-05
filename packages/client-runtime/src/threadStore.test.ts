import type { ThreadStreamItem, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { applyItem, initialThreadState } from "./threadStore.ts";

const now = "2026-01-01T00:00:00.000Z";
const projection = {
  thread: { id: "t", projectId: "p", title: "t", cwd: "/", createdAt: now, updatedAt: now },
  runs: [],
  turnItems: [],
  runtimeRequests: [],
  checkpoints: [],
};
const itemEvent = (sequence: number, text: string): ThreadStreamItem => {
  const payload: TurnItem = {
    id: "a",
    threadId: "t",
    runId: "r",
    ordinal: 1,
    type: "assistant_message",
    status: "running",
    text,
    tool: null,
    updatedAt: now,
  };
  return {
    kind: "event",
    sequence,
    event: { type: "turn-item.updated", threadId: "t", occurredAt: now, payload },
  };
};
const snapshot = (sequence: number): ThreadStreamItem => ({
  kind: "snapshot",
  snapshotSequence: sequence,
  projection,
});

describe("applyItem", () => {
  it("applies a snapshot and moves the cursor with the data in one step", () => {
    const state = applyItem(initialThreadState, snapshot(5));
    expect(state.sequence).toBe(5);
    expect(state.projection).toBe(projection);
  });

  it("ignores events before the first snapshot", () => {
    expect(applyItem(initialThreadState, itemEvent(1, "x"))).toBe(initialThreadState);
  });

  it("applying the same event twice changes nothing", () => {
    const once = applyItem(applyItem(initialThreadState, snapshot(1)), itemEvent(2, "x"));
    expect(applyItem(once, itemEvent(2, "x"))).toBe(once);
  });

  it("ignores stale events that arrive out of order", () => {
    const state = applyItem(
      applyItem(applyItem(initialThreadState, snapshot(1)), itemEvent(3, "new")),
      itemEvent(2, "old"),
    );
    expect(state.sequence).toBe(3);
    expect(state.projection!.turnItems[0]!.text).toBe("new");
  });

  it("marks the thread as deleted when thread.deleted arrives, and keeps the cursor moving", () => {
    const state = applyItem(applyItem(initialThreadState, snapshot(1)), {
      kind: "event",
      sequence: 2,
      event: { type: "thread.deleted", threadId: "t", occurredAt: now, payload: { id: "t" } },
    });
    expect(state).toMatchObject({ deleted: true, sequence: 2 });
    expect(state.projection).not.toBeNull();
  });

  it("a later snapshot replaces the projection and may move the cursor backwards", () => {
    const state = applyItem(applyItem(initialThreadState, snapshot(9)), snapshot(2));
    expect(state.sequence).toBe(2);
  });
});
