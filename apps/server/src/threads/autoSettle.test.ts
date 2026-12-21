import type { ShellThread } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createCore, createThread, id, messageCommand } from "../../test/helpers.ts";
import { pickAutoSettleCandidates, sweepAutoSettle } from "./autoSettle.ts";
import { loadProjection } from "../orchestration/projection.ts";
import { getServerSettings, updateServerSettings } from "../persistence/settings.ts";

const day = 24 * 60 * 60 * 1000;
const entry = (threadId: string, createdAt: string, extra: object = {}): ShellThread => ({
  thread: { id: threadId, projectId: "p", title: "t", cwd: "/", createdAt, updatedAt: createdAt },
  latestRun: null,
  ...extra,
});

describe("pickAutoSettleCandidates", () => {
  const cutoff = "2026-01-10T00:00:00.000Z";
  const none = () => false;

  it("picks idle, unsettled threads whose last activity is before the cutoff", () => {
    const threads = [
      entry("old", "2026-01-01T00:00:00.000Z"),
      entry("fresh", "2026-01-11T00:00:00.000Z"),
    ];
    expect(pickAutoSettleCandidates(threads, cutoff, none).map((t) => t.thread.id)).toEqual([
      "old",
    ]);
  });

  it("skips settled threads, running ones, and ones with a live terminal", () => {
    const old = "2026-01-01T00:00:00.000Z";
    const running = {
      latestRun: {
        id: "r",
        threadId: "running",
        ordinal: 1,
        status: "running" as const,
        userItemId: "i",
        stopRequested: false,
        startedAt: old,
        completedAt: null,
        error: null,
      },
    };
    const threads = [
      { ...entry("settled", old), thread: { ...entry("settled", old).thread, settledAt: old } },
      { ...entry("pinned", old), thread: { ...entry("pinned", old).thread, pinnedAt: old } },
      entry("running", old, running),
      entry("terminal", old),
    ];
    expect(
      pickAutoSettleCandidates(threads, cutoff, (threadId) => threadId === "terminal"),
    ).toEqual([]);
  });

  it("counts a recent unsettle as activity, so it starts a new countdown", () => {
    const old = "2026-01-01T00:00:00.000Z";
    const threads = [
      {
        ...entry("back", old),
        thread: { ...entry("back", old).thread, unsettledAt: "2026-01-12T00:00:00.000Z" },
      },
    ];
    expect(pickAutoSettleCandidates(threads, cutoff, none)).toEqual([]);
  });
});

describe("sweepAutoSettle", () => {
  const noTerminal = () => false;

  it("settles threads idle for longer than the configured days, and only those", () => {
    const core = createCore();
    const { threadId: idle } = createThread(core);
    const { threadId: other } = createThread(core);
    const future = Date.now() + 8 * day;
    expect(sweepAutoSettle(core.db, core.sink, noTerminal, future)).toBe(2);
    expect(loadProjection(core.db, idle)?.thread.settledAt).toEqual(expect.any(String));
    expect(loadProjection(core.db, other)?.thread.settledAt).toEqual(expect.any(String));
    expect(sweepAutoSettle(core.db, core.sink, noTerminal, future)).toBe(0);
    expect(sweepAutoSettle(core.db, core.sink, noTerminal, Date.now() + 3 * day)).toBe(0);
  });

  it("does nothing when auto-settle is off, and respects a custom number of days", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    updateServerSettings(core.db, { autoSettleDays: 0 });
    expect(sweepAutoSettle(core.db, core.sink, noTerminal, Date.now() + 365 * day)).toBe(0);
    updateServerSettings(core.db, { autoSettleDays: 2 });
    expect(sweepAutoSettle(core.db, core.sink, noTerminal, Date.now() + 3 * day)).toBe(1);
    expect(loadProjection(core.db, threadId)?.thread.settledAt).toEqual(expect.any(String));
  });

  it("leaves a thread with a queued message alone", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "one"));
    core.sink.dispatch(messageCommand(threadId, "two", { runId: id("run"), itemId: id("item") }));
    expect(sweepAutoSettle(core.db, core.sink, noTerminal, Date.now() + 30 * day)).toBe(0);
  });
});

describe("server settings", () => {
  it("defaults to 7 days and keeps what was saved", () => {
    const { db } = createCore();
    expect(getServerSettings(db)).toEqual({
      autoSettleDays: 7,
      worktreeCleanupDays: 0,
      responseStreaming: "realtime",
      autoCompactPercent: 85,
      browserAgent: "local",
      promptSuggestions: true,
      keepAwake: true,
    });
    expect(updateServerSettings(db, { autoSettleDays: 30 })).toEqual({
      autoSettleDays: 30,
      worktreeCleanupDays: 0,
      responseStreaming: "realtime",
      autoCompactPercent: 85,
      browserAgent: "local",
      promptSuggestions: true,
      keepAwake: true,
    });
    expect(updateServerSettings(db, {})).toEqual({
      autoSettleDays: 30,
      worktreeCleanupDays: 0,
      responseStreaming: "realtime",
      autoCompactPercent: 85,
      browserAgent: "local",
      promptSuggestions: true,
      keepAwake: true,
    });
    expect(updateServerSettings(db, { responseStreaming: "paragraph" })).toEqual({
      autoSettleDays: 30,
      worktreeCleanupDays: 0,
      responseStreaming: "paragraph",
      autoCompactPercent: 85,
      browserAgent: "local",
      promptSuggestions: true,
      keepAwake: true,
    });
    expect(updateServerSettings(db, { autoCompactPercent: 0 })).toMatchObject({
      autoCompactPercent: 0,
    });
  });
});
