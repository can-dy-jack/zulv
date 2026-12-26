import type { UsageSeriesCell } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_PIVOT,
  aggregatePivot,
  buildPivotData,
  setPivotSlot,
  swapPivotAxes,
} from "./pivotModel.ts";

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

describe("setPivotSlot", () => {
  it("swaps with the slot that already uses the axis", () => {
    expect(setPivotSlot(DEFAULT_PIVOT, "row", "model")).toMatchObject({
      rows: ["model"],
      columns: ["agent"],
    });
  });
  it("adds secondary levels and keeps each axis once", () => {
    const withSub = setPivotSlot(DEFAULT_PIVOT, "rowSub", "project");
    expect(withSub).toMatchObject({ rows: ["agent", "project"], columns: ["model"] });
    expect(setPivotSlot(withSub, "columnSub", "project")).toMatchObject({
      rows: ["agent"],
      columns: ["model", "project"],
    });
  });
  it("promotes a secondary level when its primary goes away, and keeps at least one row", () => {
    const both = setPivotSlot(DEFAULT_PIVOT, "column", null);
    expect(both.columns).toEqual([]);
    const sub = setPivotSlot(setPivotSlot(DEFAULT_PIVOT, "columnSub", "time"), "column", null);
    expect(sub.columns).toEqual(["time"]);
    const emptied = setPivotSlot({ ...DEFAULT_PIVOT, columns: [] }, "column", "agent");
    expect(emptied.rows).toEqual(["model"]);
    expect(emptied.columns).toEqual(["agent"]);
  });
  it("swaps rows and columns only when there are columns", () => {
    expect(swapPivotAxes(DEFAULT_PIVOT)).toMatchObject({ rows: ["model"], columns: ["agent"] });
    const flat = { ...DEFAULT_PIVOT, columns: [] };
    expect(swapPivotAxes(flat)).toBe(flat);
  });
});

describe("buildPivotData", () => {
  const series = {
    granularity: "day" as const,
    buckets: ["2026-12-08", "2026-12-09"],
    cells: [
      cell({ totalTokens: 100, input: 100 }),
      cell({ projectId: "p2", totalTokens: 10, input: 10 }),
      cell({ projectId: "p3", agentId: "pi", totalTokens: 5, input: 5 }),
    ],
  };
  const labelOf = (axis: string, key: string) =>
    axis === "project" ? "same name" : key === "" ? "unknown" : key;

  it("uses display names, ranked by tokens, and tells apart keys that share a name", () => {
    const { records, order, keys } = buildPivotData(series, labelOf);
    expect(order.agent).toEqual(["codex", "pi"]);
    expect(order.time).toEqual(["2026-12-08", "2026-12-09"]);
    expect(order.project).toEqual(["same name", "same name (p2)", "same name (p3)"]);
    expect(records.map((record) => record["project"])).toEqual(order.project);
    expect(order.project.map((name) => keys.project.get(name))).toEqual(["p1", "p2", "p3"]);
  });

  it("aggregates a group of records by measure", () => {
    const { records } = buildPivotData(series, labelOf);
    expect(aggregatePivot(records, "total", "tokens")).toBe(115);
    expect(aggregatePivot(records, "input", "tokens")).toBe(115);
    expect(aggregatePivot([], "total", "tokens")).toBeNull();
  });
});
