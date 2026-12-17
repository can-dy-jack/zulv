import { describe, expect, it } from "vite-plus/test";
import { findModelPricing, normalizeModelId } from "./pricing.ts";
import { cacheHitRate, summarizeUsage, usageDateKey } from "./summarize.ts";
import type { UsageRecord } from "./types.ts";

const record = (over: Partial<UsageRecord> = {}): UsageRecord => ({
  runId: "r1",
  threadId: "t1",
  projectId: "p1",
  agentId: "codex",
  modelId: "gpt-6.1-sol/xhigh",
  thinkingLevel: null,
  runKind: "message",
  origin: null,
  costUsd: null,
  recordedAt: Date.UTC(2026, 11, 8, 10),
  input: 1_000_000,
  cacheRead: 0,
  cacheWrite: 0,
  output: 100_000,
  reasoning: 40_000,
  ...over,
});

describe("normalizeModelId / findModelPricing", () => {
  it("drops the trailing thinking level and the bracket suffix", () => {
    expect(normalizeModelId("GPT-6.1-sol/xhigh")).toBe("gpt-6.1-sol");
    expect(normalizeModelId("gpt-6.1-sol/xhigh[1m]")).toBe("gpt-6.1-sol");
    expect(normalizeModelId("deepseek/deepseek-v4.1-flash")).toBe("deepseek/deepseek-v4.1-flash");
  });
  it("prices codex models with an effort suffix, and does not guess for unknown ones", () => {
    expect(findModelPricing("gpt-6.1-sol/ultra")?.inputPerMillionUsd).toBe(2);
    expect(findModelPricing("codex-auto-review")).toBeNull();
    // 不能借用 gpt-5.5 的价
    expect(findModelPricing("gpt-5.5-pro")).toBeNull();
    expect(findModelPricing("claude-sonnet-4-20250514")?.inputPerMillionUsd).toBe(3);
  });
});

describe("summarizeUsage", () => {
  it("estimates cost from the table, counts cache reads once and keeps reasoning out of the total", () => {
    const summary = summarizeUsage([
      record({ input: 603, cacheRead: 72_448, output: 492, reasoning: 324 }),
    ]);
    expect(summary.totals.totalTokens).toBe(73_543);
    expect(summary.totals.reasoning).toBe(324);
    const usd = (603 * 2 + 72_448 * 0.1 + 492 * 10) / 1e6;
    expect(summary.totals.costUsd).toBeCloseTo(usd, 10);
    expect(summary.totals.estimatedCostUsd).toBeCloseTo(usd, 10);
    expect(summary.totals.unpricedTokens).toBe(0);
  });

  it("does not count unknown models as zero dollars", () => {
    const summary = summarizeUsage([
      record({ modelId: "mystery", input: 10, output: 5 }),
      record({ runId: "r2", modelId: null, input: 1, output: 1 }),
    ]);
    expect(summary.totals.costUsd).toBe(0);
    expect(summary.totals.unpricedTokens).toBe(17);
    expect(summary.byModel.map((group) => group.key).sort()).toEqual(["mystery", null]);
  });

  it("prefers the cost the agent reported", () => {
    const summary = summarizeUsage([record({ costUsd: 0.5 })]);
    expect(summary.totals.costUsd).toBe(0.5);
    expect(summary.totals.estimatedCostUsd).toBe(0);
  });

  it("buckets by the client's calendar day and fills the gaps", () => {
    const late = Date.UTC(2026, 11, 8, 20, 0); // 东八区已经是 12-09 04:00
    expect(usageDateKey(late, 0)).toBe("2026-12-08");
    expect(usageDateKey(late, 480)).toBe("2026-12-09");
    const summary = summarizeUsage([record({ recordedAt: late })], {
      tzOffsetMinutes: 480,
      fill: { from: Date.UTC(2026, 11, 7, 12), to: Date.UTC(2026, 11, 10, 12) },
    });
    expect(summary.byDay.map((day) => [day.date, day.turns])).toEqual([
      ["2026-12-07", 0],
      ["2026-12-08", 0],
      ["2026-12-09", 1],
      ["2026-12-10", 0],
    ]);
  });

  it("groups by agent and project, largest first, and folds effort suffixes into one model", () => {
    const summary = summarizeUsage([
      record({ runId: "a", agentId: "codex", projectId: "p1", input: 10, output: 0 }),
      record({ runId: "b", agentId: "pi", projectId: null, modelId: "gpt-6.1-sol/low", input: 90 }),
    ]);
    expect(summary.byAgent.map((group) => group.key)).toEqual(["pi", "codex"]);
    expect(summary.byProject.map((group) => group.key)).toEqual([null, "p1"]);
    expect(summary.byModel).toHaveLength(1);
  });

  it("computes the cache hit rate", () => {
    const { totals } = summarizeUsage([record({ input: 100, cacheRead: 300, cacheWrite: 0 })]);
    expect(cacheHitRate(totals)).toBe(0.75);
    expect(cacheHitRate(summarizeUsage([]).totals)).toBeNull();
  });
});
