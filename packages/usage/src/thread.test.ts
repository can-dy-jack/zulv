import { describe, expect, it } from "vite-plus/test";
import { summarizeThread, type RunMetricsRecord } from "./thread.ts";
import { testPricing } from "./testPricing.ts";
import type { UsageRecord } from "./types.ts";

const record = (over: Partial<UsageRecord> = {}): UsageRecord => ({
  runId: "r1",
  threadId: "t1",
  projectId: "p1",
  agentId: "claude",
  modelId: "gpt-5",
  thinkingLevel: null,
  runKind: "message",
  origin: null,
  costUsd: null,
  recordedAt: 0,
  input: 1_000_000,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  ...over,
});

const metric = (over: Partial<RunMetricsRecord> = {}): RunMetricsRecord => ({
  runId: "r1",
  runKind: "message",
  startedAt: 1000,
  firstOutputMs: 500,
  durationMs: 10_000,
  modelMs: 4000,
  toolMs: 5000,
  waitMs: 1000,
  toolCalls: 3,
  reportedCostUsd: null,
  ...over,
});

describe("summarizeThread", () => {
  it("adds tokens, splits by model and computes the cache hit rate", () => {
    const summary = summarizeThread(
      [
        record({ input: 100, cacheRead: 300, output: 50, reasoning: 10 }),
        record({ runId: "r2", modelId: "claude-haiku-4-5", input: 100, output: 20 }),
        record({ runId: "r2", modelId: null, input: 0, cacheWrite: 100 }),
      ],
      [],
      testPricing,
    );
    expect(summary.tokens).toMatchObject({
      input: 200,
      cacheRead: 300,
      cacheWrite: 100,
      output: 70,
      reasoning: 10,
      total: 670,
      cacheHitRate: 0.5,
      turnsCounted: 2,
    });
    expect(summary.tokens.byModel).toEqual([
      { model: "gpt-5", total: 450 },
      { model: "claude-haiku-4-5", total: 120 },
      { model: null, total: 100 },
    ]);
  });

  it("prefers the reported cost per turn, estimates the rest and keeps unpriced tokens apart", () => {
    const summary = summarizeThread(
      [
        // reported: its estimate is ignored
        record({ runId: "r1" }),
        // estimated: 1M input of gpt-5 = $1.25
        record({ runId: "r2" }),
        // unpriced
        record({ runId: "r3", modelId: "mystery", input: 42 }),
      ],
      [metric({ runId: "r1", reportedCostUsd: 0.5 }), metric({ runId: "r2" })],
      testPricing,
    );
    expect(summary.cost).toEqual({
      totalUsd: 1.75,
      reportedUsd: 0.5,
      estimatedUsd: 1.25,
      unpricedTokens: 42,
      source: "mixed",
    });
  });

  it("counts a reported turn even without token records, and has no source without any amount", () => {
    expect(summarizeThread([], [metric({ reportedCostUsd: 0.2 })]).cost.source).toBe("reported");
    expect(summarizeThread([record({ modelId: null })], []).cost).toMatchObject({
      source: null,
      unpricedTokens: 1_000_000,
    });
  });

  it("sums timing, skips compactions for first output and estimates the output speed", () => {
    const summary = summarizeThread(
      [record({ runId: "r1", output: 400 }), record({ runId: "c", output: 9999 })],
      [
        metric({ runId: "r1", startedAt: 5000, firstOutputMs: 1000, modelMs: 2000 }),
        metric({ runId: "r2", startedAt: 3000, firstOutputMs: 3000 }),
        metric({ runId: "c", runKind: "compact", firstOutputMs: 99_000 }),
      ],
    );
    expect(summary.timing).toEqual({
      toolCalls: 9,
      durationMs: 30_000,
      modelMs: 10_000,
      toolMs: 15_000,
      waitMs: 3000,
      avgFirstOutputMs: 2000,
      // only r1 has both tokens and timing: 400 tokens / 2 s
      outputTps: 200,
      measuredTurns: 3,
      measuredSince: 1000,
    });
  });

  it("has no timing without metric rows", () => {
    expect(summarizeThread([record()], []).timing).toMatchObject({
      avgFirstOutputMs: null,
      outputTps: null,
      measuredTurns: 0,
      measuredSince: null,
    });
  });
});
