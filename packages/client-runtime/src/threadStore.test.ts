import type { RunDigest, ThreadStreamItem, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { Connection } from "./connection.ts";
import { applyHistory, applyItem, createThreadStore, initialThreadState } from "./threadStore.ts";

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
  olderRuns: [],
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

const turnItem = (id: string, runId: string, ordinal: number): TurnItem => ({
  id,
  threadId: "t",
  runId,
  ordinal,
  type: "assistant_message",
  status: "completed",
  text: id,
  tool: null,
  updatedAt: now,
});
const digest = (runId: string): RunDigest => ({ runId, lead: null, reply: "" });
/** 快照只带了 r3 的条目,r1、r2 还没加载。 */
const paged = () =>
  applyItem(initialThreadState, {
    kind: "snapshot",
    snapshotSequence: 1,
    projection: { ...projection, turnItems: [turnItem("c", "r3", 5)] },
    olderRuns: [digest("r1"), digest("r2")],
  });
const ids = (state: ReturnType<typeof paged>) => state.projection!.turnItems.map((item) => item.id);

describe("long thread history", () => {
  it("drops item events of runs that are not loaded yet, but moves the cursor", () => {
    const state = applyItem(paged(), {
      kind: "event",
      sequence: 2,
      event: {
        type: "turn-item.updated",
        threadId: "t",
        occurredAt: now,
        payload: turnItem("a", "r1", 1),
      },
    });
    expect(state.sequence).toBe(2);
    expect(ids(state)).toEqual(["c"]);
  });

  it("forgets rewound runs that were never loaded", () => {
    const state = applyItem(paged(), {
      kind: "event",
      sequence: 2,
      event: {
        type: "thread.rewound",
        threadId: "t",
        occurredAt: now,
        payload: { thread: projection.thread, runIds: ["r2", "r3"] },
      },
    } as ThreadStreamItem);
    expect(state.olderRuns.map((entry) => entry.runId)).toEqual(["r1"]);
    expect([...state.olderRunIds]).toEqual(["r1"]);
    expect(ids(state)).toEqual([]);
  });

  it("merges loaded runs in timeline order and only takes runs that are still missing", () => {
    const base = paged();
    const kept = base.projection!.turnItems[0];
    const state = applyHistory(base, {
      items: [turnItem("b2", "r2", 4), turnItem("b1", "r2", 3), turnItem("x", "r3", 6)],
      runIds: ["r2", "r3"],
    });
    expect(ids(state)).toEqual(["b1", "b2", "c"]);
    expect(state.projection!.turnItems[2]).toBe(kept);
    expect(state.olderRuns.map((entry) => entry.runId)).toEqual(["r1"]);
    // 请求途中 r1 被回退掉了:回来的条目不收
    const rewound = { ...state, olderRuns: [], olderRunIds: new Set<string>() };
    expect(applyHistory(rewound, { items: [turnItem("a", "r1", 1)], runIds: ["r1"] })).toBe(
      rewound,
    );
  });

  it("loadRuns asks the server page by page, never twice for the same run", async () => {
    const requests: Array<{ method: string; params: { runIds: string[] } }> = [];
    const connection = {
      request: async (method: string, params: { runIds: string[] }) => {
        requests.push({ method, params });
        // 服务端一次只给一个 run
        const runId = params.runIds[0]!;
        return {
          items: [turnItem(`item-${runId}`, runId, Number(runId.slice(1)))],
          runIds: [runId],
        };
      },
    } as unknown as Connection;
    const thread = createThreadStore(connection, "t");
    thread.store.setState(paged);
    await Promise.all([thread.loadRuns(["r2", "r1"]), thread.loadRuns(["r1"])]);
    expect(requests.map((request) => request.params.runIds)).toEqual([["r2", "r1"], ["r1"]]);
    expect(ids(thread.store.getState())).toEqual(["item-r1", "item-r2", "c"]);
    expect(thread.store.getState().olderRuns).toEqual([]);
    await thread.loadAllHistory();
    expect(requests).toHaveLength(2);
  });

  it("stops asking for runs the server no longer has", async () => {
    let calls = 0;
    const connection = {
      request: async () => {
        calls += 1;
        return { items: [], runIds: [] };
      },
    } as unknown as Connection;
    const thread = createThreadStore(connection, "t");
    thread.store.setState(paged);
    await thread.loadAllHistory();
    expect(calls).toBe(1);
    expect(thread.store.getState().olderRuns).toEqual([]);
  });
});
