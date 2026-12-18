import type { UsageSeriesCell } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  addCell,
  bucketLabel,
  bucketStats,
  emptyCellTotals,
  pivotValue,
  rankKeys,
  stackSeries,
} from "./usageSeries.ts";

const cell = (over: Partial<UsageSeriesCell>): UsageSeriesCell => ({
  bucket: "2026-12-08",
  agentId: "codex",
  modelId: "gpt-6",
  projectId: "p1",
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  totalTokens: 0,
  costUsd: 0,
  estimatedCostUsd: 0,
  unpricedTokens: 0,
  ...over,
});

describe("bucketStats", () => {
  it("uses the whole stack for the peak and includes inactive days in the average", () => {
    const stats = bucketStats(stackSeries(series, "agent", "tokens"), "tokens");
    expect(stats.peak).toBe(140);
    expect(stats.peakIndex).toBe(0);
    expect(stats.average).toBeCloseTo(190 / 3);
  });

  it("distinguishes an unpriced day from a zero-cost day", () => {
    const stats = bucketStats(stackSeries(series, "model", "cost"), "cost");
    expect(stats.average).toBe(0.5);
    const unpriced = { ...series, cells: [series.cells[1]!] };
    const unknown = bucketStats(stackSeries(unpriced, "agent", "cost"), "cost");
    expect(unknown.amounts).toEqual([null, 0, 0]);
    expect(unknown.peak).toBeNull();
    expect(unknown.average).toBeNull();
  });
});

const series = {
  buckets: ["2026-12-08", "2026-12-09", "2026-12-10"],
  cells: [
    cell({ input: 100, totalTokens: 100, costUsd: 1 }),
    cell({
      agentId: "pi",
      modelId: "",
      input: 10,
      cacheRead: 30,
      totalTokens: 40,
      unpricedTokens: 40,
    }),
    cell({ bucket: "2026-12-10", input: 50, totalTokens: 50, costUsd: 0.5 }),
  ],
};

describe("stackSeries", () => {
  it("makes one series per dimension value with a value for every bucket, largest first", () => {
    const stacks = stackSeries(series, "agent", "tokens");
    expect(stacks.map((item) => item.key)).toEqual(["codex", "pi"]);
    expect(stacks[0]!.values).toEqual([100, 0, 50]);
    expect(stacks[1]!.values).toEqual([40, 0, 0]);
    expect(stacks[0]!.total.totalTokens).toBe(150);
  });

  it("stacks money instead of tokens, leaving unpriced usage at zero", () => {
    const stacks = stackSeries(series, "model", "cost");
    expect(stacks.map((item) => [item.key, item.values])).toEqual([
      ["gpt-6", [1, 0, 0.5]],
      ["", [0, 0, 0]],
    ]);
  });

  it("ignores cells outside the bucket list", () => {
    const stacks = stackSeries({ buckets: ["2026-12-09"], cells: series.cells }, "agent", "tokens");
    expect(stacks).toEqual([]);
  });
});

const totalsOf = (agent: string) => {
  const sum = emptyCellTotals();
  for (const item of series.cells) if (item.agentId === agent) addCell(sum, item);
  return sum;
};

describe("rankKeys", () => {
  it("orders by total tokens, and the time axis by bucket including empty ones", () => {
    expect(rankKeys(series, "agent")).toEqual(["codex", "pi"]);
    expect(rankKeys(series, "model")).toEqual(["gpt-6", ""]);
    expect(rankKeys(series, "time")).toEqual(series.buckets);
  });
});

describe("pivotValue", () => {
  const totals = totalsOf("pi");
  it("follows the global metric for the total and leaves empty or unpriced cells blank", () => {
    expect(pivotValue(totals, "total", "tokens")).toBe(40);
    expect(pivotValue(totals, "total", "cost")).toBeNull();
    expect(pivotValue(totalsOf("none"), "total", "tokens")).toBeNull();
  });
  it("computes the cache hit rate from summed parts", () => {
    expect(pivotValue(totals, "cacheHit", "tokens")).toBe(0.75);
    expect(pivotValue(totals, "cacheRead", "tokens")).toBe(30);
  });
});

describe("bucketLabel", () => {
  it("labels buckets by granularity", () => {
    expect(bucketLabel("2026-12-08T09", "hour")).toBe("09:00");
    expect(bucketLabel("2026-12-08T09", "hour", true)).toBe("2026-12-08 09:00");
    expect(bucketLabel("2026-12-08", "day")).toBe("12-08");
    expect(bucketLabel("2026-12", "month")).toBe("2026-12");
  });
});
