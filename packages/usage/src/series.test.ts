import { describe, expect, it } from "vite-plus/test";
import { chooseGranularity, summarizeUsageCells, usageBucketKey, usageBuckets } from "./series.ts";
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
  output: 0,
  reasoning: 0,
  ...over,
});

const at = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h);

describe("usage series", () => {
  it("keys buckets in the client's time zone", () => {
    const ts = at(2026, 12, 8, 20);
    expect(usageBucketKey(ts, 480, "hour")).toBe("2026-12-09T04");
    expect(usageBucketKey(ts, 480, "day")).toBe("2026-12-09");
    expect(usageBucketKey(ts, 0, "month")).toBe("2026-12");
    expect(usageBucketKey(ts, 0, "year")).toBe("2026");
  });

  it("picks the axis granularity from the range", () => {
    expect(chooseGranularity(at(2026, 12, 8, 0), at(2026, 12, 8, 15), 0)).toBe("hour");
    expect(chooseGranularity(at(2026, 12, 2), at(2026, 12, 8), 0)).toBe("day");
    expect(chooseGranularity(at(2026, 11, 1), at(2026, 12, 8), 0)).toBe("day");
    expect(chooseGranularity(at(2025, 12, 9), at(2026, 12, 8), 0)).toBe("month");
    expect(chooseGranularity(at(2023, 1, 1), at(2026, 12, 8), 0)).toBe("year");
  });

  it("fills every bucket of the range", () => {
    expect(usageBuckets(at(2026, 12, 8, 3), at(2026, 12, 8, 9), 0, "hour")).toHaveLength(24);
    expect(usageBuckets(at(2026, 12, 7), at(2026, 12, 9), 0, "day")).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ]);
    expect(usageBuckets(at(2025, 11, 20), at(2026, 2, 3), 0, "month")).toEqual([
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
    ]);
    expect(usageBuckets(at(2024, 5, 1), at(2026, 2, 3), 0, "year")).toEqual([
      "2024",
      "2025",
      "2026",
    ]);
  });

  it("sums records into bucket x agent x model x project cells", () => {
    const cells = summarizeUsageCells(
      [
        record({ runId: "a" }),
        record({ runId: "b", recordedAt: at(2026, 12, 8, 11) }),
        record({ runId: "c", agentId: "pi", projectId: null, modelId: "mystery", input: 5 }),
        record({ runId: "d", recordedAt: at(2026, 12, 9, 1) }),
      ],
      { tzOffsetMinutes: 0, granularity: "day", resolvePricing: testPricing },
    );
    expect(cells.map((cell) => [cell.bucket, cell.agentId, cell.modelId, cell.projectId])).toEqual([
      ["2026-12-08", "codex", "gpt-6.1-sol", "p1"],
      ["2026-12-08", "pi", "mystery", ""],
      ["2026-12-09", "codex", "gpt-6.1-sol", "p1"],
    ]);
    expect(cells[0]).toMatchObject({ totalTokens: 2_000_000, costUsd: 4, unpricedTokens: 0 });
    expect(cells[1]).toMatchObject({ totalTokens: 5, costUsd: 0, unpricedTokens: 5 });
  });
});
