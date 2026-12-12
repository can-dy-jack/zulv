import type { DomainEvent, Run, ThreadProjection, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { applyEvent, applyShellEvent, upsert } from "./reducer.ts";

const now = "2026-01-01T00:00:00.000Z";
const thread = { id: "t", projectId: "p", title: "t", cwd: "/", createdAt: now, updatedAt: now };
const empty: ThreadProjection = {
  thread,
  runs: [],
  turnItems: [],
  runtimeRequests: [],
  checkpoints: [],
};
const run = (overrides: Partial<Run> = {}): Run => ({
  id: "r1",
  threadId: "t",
  ordinal: 1,
  status: "running",
  userItemId: "i",
  stopRequested: false,
  startedAt: now,
  completedAt: null,
  error: null,
  ...overrides,
});
const item = (id: string, ordinal: number, text = ""): TurnItem => ({
  id,
  threadId: "t",
  runId: "r1",
  ordinal,
  type: "assistant_message",
  status: "running",
  text,
  tool: null,
  updatedAt: now,
});
const itemEvent = (payload: TurnItem): DomainEvent => ({
  type: "turn-item.updated",
  threadId: "t",
  occurredAt: now,
  payload,
});

describe("upsert", () => {
  it("replaces only the matching element and keeps the others by reference", () => {
    const a = item("a", 1);
    const b = item("b", 2);
    const next = upsert([a, b], item("b", 2, "new"), (i) => i.id);
    expect(next[0]).toBe(a);
    expect(next[1]).not.toBe(b);
    expect(next[1]!.text).toBe("new");
  });

  it("inserts new elements in order when a comparator is given", () => {
    const next = upsert(
      [item("a", 1), item("c", 3)],
      item("b", 2),
      (i) => i.id,
      (x, y) => x.ordinal - y.ordinal,
    );
    expect(next.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
});

describe("applyEvent", () => {
  it("overwrites entities by id and leaves unrelated items untouched", () => {
    let p = applyEvent(empty, itemEvent(item("a", 1, "x")));
    p = applyEvent(p, itemEvent(item("b", 2, "y")));
    const a = p.turnItems[0];
    p = applyEvent(p, itemEvent(item("b", 2, "yy")));
    expect(p.turnItems[0]).toBe(a);
    expect(p.turnItems[1]!.text).toBe("yy");
    expect(p.turnItems).toHaveLength(2);
  });

  it("replaces the thread when it is settled or unsettled", () => {
    const settled = applyEvent(empty, {
      type: "thread.settled",
      threadId: "t",
      occurredAt: now,
      payload: { ...thread, settledAt: now },
    });
    expect(settled.thread.settledAt).toBe(now);
  });

  it("keeps runs ordered by ordinal and replaces on update", () => {
    let p = applyEvent(empty, {
      type: "run.created",
      threadId: "t",
      occurredAt: now,
      payload: run({ id: "r2", ordinal: 2 }),
    });
    p = applyEvent(p, { type: "run.created", threadId: "t", occurredAt: now, payload: run() });
    p = applyEvent(p, {
      type: "run.updated",
      threadId: "t",
      occurredAt: now,
      payload: run({ status: "completed" }),
    });
    expect(p.runs.map((r) => [r.id, r.status])).toEqual([
      ["r1", "completed"],
      ["r2", "running"],
    ]);
  });
});

describe("applyShellEvent", () => {
  it("tracks thread creation and the latest run per thread", () => {
    let shell = applyShellEvent(
      { projects: [], threads: [] },
      { type: "thread.created", threadId: "t", occurredAt: now, payload: thread },
    );
    shell = applyShellEvent(shell, {
      type: "run.created",
      threadId: "t",
      occurredAt: now,
      payload: run(),
    });
    shell = applyShellEvent(shell, {
      type: "run.updated",
      threadId: "t",
      occurredAt: now,
      payload: run({ status: "completed" }),
    });
    expect(shell.threads[0]!.latestRun).toMatchObject({ id: "r1", status: "completed" });
  });

  it("does not let queued or cancelled runs replace the latest visible run", () => {
    let shell = applyShellEvent(
      { projects: [], threads: [] },
      { type: "thread.created", threadId: "t", occurredAt: now, payload: thread },
    );
    const at = (payload: Run): DomainEvent => ({
      type: "run.updated",
      threadId: "t",
      occurredAt: now,
      payload,
    });
    shell = applyShellEvent(shell, at(run({ status: "running" })));
    shell = applyShellEvent(
      shell,
      at(run({ id: "r2", ordinal: 2, status: "queued", queuedText: "x" })),
    );
    expect(shell.threads[0]!.latestRun).toMatchObject({ id: "r1", status: "running" });
    shell = applyShellEvent(shell, at(run({ id: "r2", ordinal: 2, status: "cancelled" })));
    expect(shell.threads[0]!.latestRun).toMatchObject({ id: "r1" });
    shell = applyShellEvent(
      shell,
      at(run({ id: "r3", ordinal: 3, status: "queued", queuedText: "y" })),
    );
    shell = applyShellEvent(shell, at(run({ id: "r3", ordinal: 3, status: "starting" })));
    expect(shell.threads[0]!.latestRun).toMatchObject({ id: "r3", status: "starting" });
  });

  it("removes a deleted thread from the list", () => {
    let shell = applyShellEvent(
      { projects: [], threads: [] },
      { type: "thread.created", threadId: "t", occurredAt: now, payload: thread },
    );
    expect(shell.threads).toHaveLength(1);
    shell = applyShellEvent(shell, {
      type: "thread.deleted",
      threadId: "t",
      occurredAt: now,
      payload: { id: "t" },
    });
    expect(shell.threads).toEqual([]);
  });

  it("keeps the latest run when a thread is settled and unsettled", () => {
    let shell = applyShellEvent(
      { projects: [], threads: [] },
      { type: "thread.created", threadId: "t", occurredAt: now, payload: thread },
    );
    shell = applyShellEvent(shell, {
      type: "run.created",
      threadId: "t",
      occurredAt: now,
      payload: run({ status: "completed" }),
    });
    shell = applyShellEvent(shell, {
      type: "thread.settled",
      threadId: "t",
      occurredAt: now,
      payload: { ...thread, settledAt: now },
    });
    expect(shell.threads[0]).toMatchObject({
      thread: { settledAt: now },
      latestRun: { id: "r1" },
    });
    shell = applyShellEvent(shell, {
      type: "thread.unsettled",
      threadId: "t",
      occurredAt: now,
      payload: { ...thread, unsettledAt: now },
    });
    expect(shell.threads[0]!.thread).not.toHaveProperty("settledAt");
    expect(shell.threads[0]!.latestRun).toMatchObject({ id: "r1" });
    shell = applyShellEvent(shell, {
      type: "thread.pinned",
      threadId: "t",
      occurredAt: now,
      payload: { ...thread, pinnedAt: now },
    });
    expect(shell.threads[0]).toMatchObject({ thread: { pinnedAt: now }, latestRun: { id: "r1" } });
  });

  it("follows a retitled thread in the thread view and the sidebar", () => {
    const retitled = {
      ...thread,
      title: "Better",
      titleRegeneration: { requestId: "c", startedAt: now },
    };
    const event: DomainEvent = {
      type: "thread.titleChanged",
      threadId: "t",
      occurredAt: now,
      payload: retitled,
    };
    const projection = applyEvent(
      { thread, runs: [], turnItems: [], runtimeRequests: [], checkpoints: [] },
      event,
    );
    expect(projection.thread).toEqual(retitled);
    const shell = applyShellEvent(
      { projects: [], threads: [{ thread, latestRun: run({ status: "completed" }) }] },
      event,
    );
    expect(shell.threads[0]).toMatchObject({ thread: retitled, latestRun: { id: "r1" } });
  });

  it("tracks usedAgentIds only when runs actually start with an agent, not on agent switch", () => {
    let shell = applyShellEvent(
      { projects: [], threads: [] },
      {
        type: "thread.created",
        threadId: "t",
        occurredAt: now,
        payload: { ...thread, agentId: "a" },
      },
    );
    expect(shell.threads[0]!.usedAgentIds).toBeUndefined();
    // a 真正跑了一轮
    shell = applyShellEvent(shell, {
      type: "run.updated",
      threadId: "t",
      occurredAt: now,
      payload: run({ id: "r1", ordinal: 1, status: "running", agentId: "a" }),
    });
    expect(shell.threads[0]!.usedAgentIds).toEqual(["a"]);
    // 切到 b 但没发消息:usedAgentIds 不变
    shell = applyShellEvent(shell, {
      type: "thread.agentChanged",
      threadId: "t",
      occurredAt: now,
      payload: { ...thread, agentId: "b" },
    });
    expect(shell.threads[0]!.thread.agentId).toBe("b");
    expect(shell.threads[0]!.usedAgentIds).toEqual(["a"]);
    // 压缩 run 和排队/取消的 run 不计入
    shell = applyShellEvent(shell, {
      type: "run.updated",
      threadId: "t",
      occurredAt: now,
      payload: run({ id: "r2", ordinal: 2, status: "running", kind: "compact", agentId: "b" }),
    });
    expect(shell.threads[0]!.usedAgentIds).toEqual(["a"]);
    // b 真正跑了一轮后才出现两个
    shell = applyShellEvent(shell, {
      type: "run.updated",
      threadId: "t",
      occurredAt: now,
      payload: run({ id: "r3", ordinal: 3, status: "running", agentId: "b" }),
    });
    expect(shell.threads[0]!.usedAgentIds).toEqual(["a", "b"]);
  });

  it("ignores events for unknown threads and unrelated event types", () => {
    const shell = { projects: [], threads: [] };
    expect(
      applyShellEvent(shell, {
        type: "run.updated",
        threadId: "x",
        occurredAt: now,
        payload: run({ threadId: "x" }),
      }),
    ).toBe(shell);
    expect(applyShellEvent(shell, itemEvent(item("a", 1)))).toBe(shell);
  });
});

describe("thread.rewound", () => {
  const rewound: DomainEvent = {
    type: "thread.rewound",
    threadId: "t",
    occurredAt: now,
    payload: { thread: { ...thread, title: "after" }, runIds: ["r2"] },
  };

  it("drops the rewound runs with their items, requests and checkpoints", () => {
    const projection: ThreadProjection = {
      thread,
      runs: [run({ status: "completed" }), run({ id: "r2", ordinal: 2, status: "completed" })],
      turnItems: [item("a", 1), { ...item("b", 2), runId: "r2" }],
      runtimeRequests: [
        {
          id: "q",
          threadId: "t",
          runId: "r2",
          title: "x",
          options: [],
          status: "resolved",
          selectedOptionId: null,
        },
      ],
      checkpoints: [{ runId: "r2", threadId: "t", capturedAt: now, files: [] }],
    };
    const next = applyEvent(projection, rewound);
    expect(next.thread.title).toBe("after");
    expect(next.runs.map((r) => r.id)).toEqual(["r1"]);
    expect(next.turnItems.map((i) => i.id)).toEqual(["a"]);
    expect(next.runtimeRequests).toEqual([]);
    expect(next.checkpoints).toEqual([]);
  });

  it("forgets the sidebar's latest run and updates usedAgentIds when rewound", () => {
    const shell = {
      projects: [],
      threads: [
        {
          thread,
          latestRun: run({ id: "r2", ordinal: 2, status: "completed", agentId: "b" }),
          usedAgentIds: ["a", "b"],
        },
      ],
    };
    const next = applyShellEvent(shell, {
      ...rewound,
      payload: { ...rewound.payload, usedAgentIds: ["a"] },
    });
    expect(next.threads[0]).toMatchObject({
      thread: { title: "after" },
      latestRun: null,
      usedAgentIds: ["a"],
    });
    const created = applyShellEvent(next, {
      type: "run.created",
      threadId: "t",
      occurredAt: now,
      payload: run({ id: "r3", ordinal: 2, status: "starting" }),
    });
    expect(created.threads[0]!.latestRun?.id).toBe("r3");
    expect(created.threads[0]!.usedAgentIds).toEqual(["a"]);
  });
});
