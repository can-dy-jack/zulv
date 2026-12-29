import type { ContextBreakdown, ContextUsage, ThreadStats } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  contextView,
  formatCredits,
  formatDuration,
  hasCost,
  hasUsage,
  timeSegments,
  tokenSegments,
} from "./usageView.ts";

const context = (over: Partial<ContextUsage> = {}): ContextUsage => ({
  used: 50_000,
  size: 200_000,
  agentId: "claude",
  nativeCompaction: true,
  autoCompacts: true,
  updatedAt: "2026-12-20T00:00:00.000Z",
  ...over,
});

const breakdown = (over: Partial<ContextBreakdown> = {}): ContextBreakdown => ({
  categories: [
    { key: "systemPrompt", label: "System prompt", tokens: 2000 },
    { key: "deferredTools", label: "System tools (deferred)", tokens: 11_000 },
    { key: "messages", label: "Messages", tokens: 48_000 },
    { key: null, label: "Something new", tokens: 1000 },
  ],
  used: 51_000,
  size: 200_000,
  reserved: 33_000,
  measuredAt: 5,
  agentId: "claude",
  ...over,
});

const stats = (over: Partial<ThreadStats["tokens"]> = {}): ThreadStats => ({
  tokens: {
    input: 100,
    cacheRead: 700,
    cacheWrite: 0,
    output: 200,
    reasoning: 0,
    total: 1000,
    cacheHitRate: 0.875,
    turnsCounted: 1,
    byModel: [],
    ...over,
  },
  cost: { totalUsd: 0, reportedUsd: 0, estimatedUsd: 0, unpricedTokens: 0, source: null },
  activity: {
    turns: 1,
    agentTurns: 0,
    compactions: 0,
    toolCalls: 0,
    durationMs: 0,
    modelMs: 0,
    toolMs: 0,
    waitMs: 0,
    avgFirstOutputMs: null,
    outputTps: null,
    measuredTurns: 0,
    finishedTurns: 1,
    measuredSince: null,
  },
  credits: { total: [], byRun: {} },
  breakdown: { supported: false, data: null, stale: true },
});

describe("contextView", () => {
  it("uses the live numbers and draws the agent's breakdown against the window", () => {
    const view = contextView(context(), breakdown(), null);
    expect(view).toMatchObject({
      used: 50_000,
      size: 200_000,
      percent: 25,
      deferred: 11_000,
      reserved: 33_000,
      measuredAt: 5,
    });
    expect(view?.categories?.map((category) => [category.key, category.share])).toEqual([
      ["systemPrompt", 0.01],
      ["messages", 0.24],
      [null, 0.005],
    ]);
    expect(view?.categories?.map((category) => category.color)).toEqual([
      "var(--chart-1)",
      "var(--chart-7)",
      "var(--chart-10)",
    ]);
  });

  it("ignores another agent's breakdown and falls back to the window size it knows", () => {
    expect(
      contextView(context({ agentId: "codex", size: null }), breakdown(), 400_000),
    ).toMatchObject({ categories: null, reserved: null, size: 400_000, percent: 13 });
    expect(contextView(undefined, null, 1000)).toBeNull();
    expect(contextView(context({ estimated: true }), null, null)?.estimated).toBe(true);
  });
});

describe("contextView window", () => {
  it("draws the bar against the window in the header, not the one measured with it", () => {
    const view = contextView(context(), { ...breakdown(), size: 100_000 }, null);
    expect(view?.size).toBe(200_000);
    expect(view?.categories?.[0]?.share).toBe(0.01);
  });
});

describe("segments", () => {
  it("leaves out empty token parts", () => {
    expect(tokenSegments(stats().tokens)).toEqual([
      { key: "cacheRead", tokens: 700, share: 0.7 },
      { key: "input", tokens: 100, share: 0.1 },
      { key: "output", tokens: 200, share: 0.2 },
    ]);
    expect(tokenSegments(stats({ total: 0 }).tokens)).toEqual([]);
  });

  it("splits time into model, tools and approvals", () => {
    const activity = { ...stats().activity, modelMs: 3000, toolMs: 1000, waitMs: 0 };
    expect(timeSegments(activity)).toEqual([
      { key: "model", tokens: 3000, share: 0.75 },
      { key: "tool", tokens: 1000, share: 0.25 },
    ]);
  });
});

describe("formatDuration", () => {
  it("picks a readable unit", () => {
    expect(formatDuration(850)).toBe("850ms");
    expect(formatDuration(2400)).toBe("2.4s");
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(185_000)).toBe("3m 05s");
    expect(formatDuration(3_900_000)).toBe("1h 05m");
  });
});

describe("what to show", () => {
  it("shows the group once there is context usage or a turn", () => {
    expect(hasUsage(null, undefined)).toBe(false);
    expect(hasUsage(null, context())).toBe(true);
    expect(hasUsage(stats(), undefined)).toBe(true);
    const empty = stats({ turnsCounted: 0 });
    expect(hasUsage({ ...empty, activity: { ...empty.activity, turns: 0 } }, undefined)).toBe(
      false,
    );
  });

  it("shows cost only with an amount or unpriced tokens to explain", () => {
    expect(hasCost(stats().cost)).toBe(false);
    expect(hasCost({ ...stats().cost, unpricedTokens: 5 })).toBe(true);
    expect(hasCost({ ...stats().cost, source: "estimated" })).toBe(true);
  });
});

describe("formatCredits", () => {
  it("writes the amount with the agent's unit, small amounts as <0.01", () => {
    expect(formatCredits([{ amount: 0.1566, unit: "credit", unitPlural: "credits" }], "en")).toBe(
      "0.16 credits",
    );
    expect(formatCredits([{ amount: 1, unit: "credit", unitPlural: "credits" }], "en")).toBe(
      "1 credit",
    );
    expect(formatCredits([{ amount: 0.004, unit: "credit" }], "en")).toBe("<0.01 credit");
    expect(
      formatCredits(
        [
          { amount: 2, unit: "credit", unitPlural: "credits" },
          { amount: 3, unit: "request", unitPlural: "requests" },
        ],
        "en",
      ),
    ).toBe("2 credits · 3 requests");
  });
  it("is null when there is nothing to show", () => {
    expect(formatCredits([], "en")).toBeNull();
    expect(formatCredits([{ amount: 0, unit: "credit" }], "en")).toBeNull();
  });
});
