import type { Run, ShellStreamItem, Thread } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createNotificationDetector, MAX_EVENT_AGE_MS, MAX_TRACKED_RUNS } from "./detector.ts";

const NOW = Date.parse("2026-01-01T00:10:00.000Z");
const at = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();
let ordinal = 0;
const run = (id: string, status: Run["status"], overrides: Partial<Run> = {}): Run => ({
  id,
  threadId: "t1",
  ordinal: (ordinal += 1),
  status,
  userItemId: `u-${id}`,
  stopRequested: false,
  startedAt: at(),
  completedAt: null,
  error: null,
  ...overrides,
});
const runEvent = (
  payload: Run,
  type: "run.created" | "run.updated" = "run.updated",
  occurredAt = at(),
): ShellStreamItem => ({
  kind: "event",
  sequence: 1,
  event: { type, threadId: payload.threadId, occurredAt, payload },
});
const snapshot = (latestRuns: Run[]): ShellStreamItem => ({
  kind: "snapshot",
  snapshotSequence: 1,
  shell: {
    projects: [],
    threads: latestRuns.map((latestRun) => ({
      thread: { id: latestRun.threadId } as Thread,
      latestRun,
    })),
  },
});
const detector = () => createNotificationDetector({ now: () => NOW });

describe("createNotificationDetector", () => {
  it("reports completed, failed and approval transitions", () => {
    const d = detector();
    expect(d.observe(runEvent(run("a", "running"), "run.created"))).toEqual([]);
    expect(d.observe(runEvent(run("a", "waiting")))).toEqual([
      { kind: "approval", threadId: "t1", runId: "a" },
    ]);
    expect(d.observe(runEvent(run("a", "running")))).toEqual([]);
    expect(d.observe(runEvent(run("a", "completed")))).toEqual([
      { kind: "completed", threadId: "t1", runId: "a" },
    ]);
    expect(d.observe(runEvent(run("b", "failed", { error: "boom" }), "run.created"))).toEqual([
      { kind: "failed", threadId: "t1", runId: "b", error: "boom" },
    ]);
  });

  it("does not repeat the same status, but notifies each new approval", () => {
    const d = detector();
    d.observe(runEvent(run("a", "running"), "run.created"));
    expect(d.observe(runEvent(run("a", "waiting")))).toHaveLength(1);
    expect(d.observe(runEvent(run("a", "waiting")))).toHaveLength(0);
    d.observe(runEvent(run("a", "running")));
    expect(d.observe(runEvent(run("a", "waiting")))).toHaveLength(1);
  });

  it("ignores snapshots, stopped, cancelled and compaction runs", () => {
    const d = detector();
    expect(d.observe(snapshot([run("a", "completed")]))).toEqual([]);
    expect(d.observe(runEvent(run("a", "completed")))).toEqual([]);
    expect(d.observe(runEvent(run("b", "interrupted")))).toEqual([]);
    expect(d.observe(runEvent(run("c", "cancelled")))).toEqual([]);
    expect(d.observe(runEvent(run("d", "completed", { kind: "compact" })))).toEqual([]);
    expect(d.observe({ kind: "projects", projects: [] })).toEqual([]);
  });

  it("drops events that are too old (replay after reconnecting)", () => {
    const d = detector();
    expect(
      d.observe(runEvent(run("a", "completed"), "run.updated", at(-MAX_EVENT_AGE_MS - 1))),
    ).toEqual([]);
    expect(
      d.observe(runEvent(run("b", "completed"), "run.updated", at(-MAX_EVENT_AGE_MS))),
    ).toHaveLength(1);
  });

  it("stays quiet about completion while the thread still has queued messages", () => {
    const d = detector();
    d.observe(runEvent(run("a", "running"), "run.created"));
    d.observe(runEvent(run("q", "queued"), "run.created"));
    expect(d.observe(runEvent(run("a", "completed")))).toEqual([]);
    d.observe(runEvent(run("q", "starting")));
    expect(d.observe(runEvent(run("q", "completed")))).toHaveLength(1);
  });

  it("still reports failures with queued messages, and forgets queues of deleted threads", () => {
    const d = detector();
    d.observe(runEvent(run("a", "running"), "run.created"));
    d.observe(runEvent(run("q", "queued"), "run.created"));
    expect(d.observe(runEvent(run("a", "failed")))).toHaveLength(1);
    d.observe({
      kind: "event",
      sequence: 2,
      event: { type: "thread.deleted", threadId: "t1", occurredAt: at(), payload: { id: "t1" } },
    });
    expect(d.observe(runEvent(run("b", "completed"), "run.created"))).toHaveLength(1);
  });

  it("bounds the number of remembered runs", () => {
    const d = detector();
    for (let i = 0; i <= MAX_TRACKED_RUNS; i++)
      d.observe(runEvent(run(`r${i}`, "running"), "run.created"));
    // 最早的 run 已被忘掉:它的"完成"没有上次状态可比,照常通知
    expect(d.observe(runEvent(run("r0", "completed")))).toHaveLength(1);
  });
});
