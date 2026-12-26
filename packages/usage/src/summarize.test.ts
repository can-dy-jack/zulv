import { describe, expect, it } from "vite-plus/test";
import {
  cacheHitRate,
  summarizePatterns,
  summarizeUsage as summarizeWith,
  usageDateKey,
  type SummarizeUsageOptions,
} from "./summarize.ts";
import { testPricing } from "./testPricing.ts";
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

const summarizeUsage = (
  records: Parameters<typeof summarizeWith>[0],
  options: SummarizeUsageOptions = {},
) => summarizeWith(records, { resolvePricing: testPricing, ...options });

describe("usage patterns", () => {
  it("keeps local hours, normalized models, pricing and distinct turns across a year boundary", () => {
    const at = Date.UTC(2025, 11, 31, 18, 45);
    const records = [
      record({ recordedAt: at, costUsd: 1 }),
      record({ recordedAt: at, modelId: null }),
      record({ recordedAt: at - 86400000, runId: "earlier" }),
      record({ recordedAt: at + 2 * 86400000, runId: "later" }),
    ];
    const options = {
      from: at - 5 * 86400000,
      to: at + 2 * 86400000,
      tzOffsetMinutes: 330,
      resolvePricing: testPricing,
    };
    const result = summarizePatterns(records, options);
    expect(result.totals).toEqual(summarizeUsage(records).totals);
    expect(result.days.map((day) => day.date)).toEqual(["2025-12-31", "2026-01-01", "2026-01-03"]);
    expect(result.days[1]).toMatchObject({
      turns: 1,
      agents: [{ key: "codex", turns: 1, costUsd: 1, unpricedTokens: 1100000 }],
    });
    expect(result.hours[0]).toMatchObject({
      turns: 3,
      totalTokens: 4400000,
      model: [
        { key: "gpt-6.1-sol", turns: 3 },
        { key: null, turns: 1 },
      ],
    });
    expect(result.week.map((day) => day.count)).toEqual([1, 1, 1, 1, 1, 2, 1]);
    expect(result.week[3]?.hours[0]).toMatchObject({ turns: 1, totalTokens: 2200000 });
    expect(result.longest).toBe(2);
    expect(result.streak).toBe(1);
    expect(summarizePatterns(records, { ...options, to: options.to + 86400000 }).streak).toBe(0);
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

  it("counts a run once however many models it used, while tokens and money add up per model", () => {
    const summary = summarizeUsage([
      record({ runId: "r1", modelId: "claude-sonnet-5[1m]", input: 1_000_000, output: 0 }),
      record({ runId: "r1", modelId: "claude-haiku-4-5", input: 1_000_000, output: 0 }),
      record({ runId: "r2", modelId: "claude-haiku-4-5", input: 1_000_000, output: 0 }),
    ]);
    expect(summary.totals.turns).toBe(2);
    expect(summary.byDay[0]?.turns).toBe(2);
    expect(summary.byAgent[0]?.turns).toBe(2);
    expect(summary.byProject[0]?.turns).toBe(2);
    expect(summary.totals.totalTokens).toBe(3_000_000);
    expect(summary.totals.costUsd).toBeCloseTo(2 + 1 + 1, 10);
    expect(Object.fromEntries(summary.byModel.map((group) => [group.key, group.turns]))).toEqual({
      "claude-haiku-4-5": 2,
      "claude-sonnet-5": 1,
    });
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

  it("groups a model used through different channels and agents, and keeps the sources", () => {
    const use = (runId: string, agentId: string, modelId: string, input: number) =>
      record({ runId, agentId, modelId, input, output: 0 });
    const summary = summarizeUsage([
      use("a", "opencode", "opencode-go/deepseek-v4.1-flash", 30),
      use("b", "claude", "deepseek-v4.1-flash[1m]", 20),
      use("c", "vibe", "deepseek-v4-1-flash-1017", 10),
      // 自动路由不是具体模型,不同渠道的不合
      use("d", "pi", "openrouter/auto", 2),
      use("e", "opencode", "kilo/auto", 1),
    ]);
    expect(summary.byModel.map((group) => [group.key, group.totalTokens])).toEqual([
      ["deepseek-v4.1-flash", 50],
      ["deepseek-v4-1-flash-1017", 10],
      ["openrouter/auto", 2],
      ["kilo/auto", 1],
    ]);
    expect(
      summary.byModel[0]?.sources.map(({ agentId, model, totalTokens }) => ({
        agentId,
        model,
        totalTokens,
      })),
    ).toEqual([
      { agentId: "opencode", model: "opencode-go/deepseek-v4.1-flash", totalTokens: 30 },
      { agentId: "claude", model: "deepseek-v4.1-flash", totalTokens: 20 },
    ]);
  });

  it("computes the cache hit rate", () => {
    const { totals } = summarizeUsage([record({ input: 100, cacheRead: 300, cacheWrite: 0 })]);
    expect(cacheHitRate(totals)).toBe(0.75);
    expect(cacheHitRate(summarizeUsage([]).totals)).toBeNull();
  });
});
