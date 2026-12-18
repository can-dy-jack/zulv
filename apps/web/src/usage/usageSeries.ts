import type { UsageSeries, UsageSeriesCell } from "@zulv/contracts";
import { cacheHitRate, metricValue, type Metric } from "./usageFormat.ts";

export type Dimension = "agent" | "model" | "project";
/** 透视图的轴:三个分组维度加时间。 */
export type Axis = Dimension | "time";
export type Granularity = UsageSeries["granularity"];

/** 一个格子或一组格子相加的结果(不含回合数:见 `UsageSeriesCell`)。 */
export interface CellTotals {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly reasoning: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly estimatedCostUsd: number;
  readonly unpricedTokens: number;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export const emptyCellTotals = (): CellTotals => ({
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  totalTokens: 0,
  costUsd: 0,
  estimatedCostUsd: 0,
  unpricedTokens: 0,
});

export function addCell(target: CellTotals, cell: CellTotals): void {
  const sum: Mutable<CellTotals> = target;
  sum.input += cell.input;
  sum.cacheRead += cell.cacheRead;
  sum.cacheWrite += cell.cacheWrite;
  sum.output += cell.output;
  sum.reasoning += cell.reasoning;
  sum.totalTokens += cell.totalTokens;
  sum.costUsd += cell.costUsd;
  sum.estimatedCostUsd += cell.estimatedCostUsd;
  sum.unpricedTokens += cell.unpricedTokens;
}

/** 格子在某条轴上的键:时间是桶,其余是 id("" 为未知的模型或项目)。 */
export function axisKey(cell: UsageSeriesCell, axis: Axis): string {
  switch (axis) {
    case "time":
      return cell.bucket;
    case "agent":
      return cell.agentId;
    case "model":
      return cell.modelId;
    case "project":
      return cell.projectId;
  }
}

/** 堆叠图和透视图里一格的数:token 是总量,金额只算有价的部分。 */
export const cellMetric = (cell: CellTotals, metric: Metric): number =>
  metric === "tokens" ? cell.totalTokens : cell.costUsd;

/** 轴上的取值顺序:时间按桶(含没有用量的),其余按总 token 从多到少。 */
export function rankKeys(series: Pick<UsageSeries, "buckets" | "cells">, axis: Axis): string[] {
  if (axis === "time") return [...series.buckets];
  const groups = new Map<string, CellTotals>();
  for (const cell of series.cells) {
    const key = axisKey(cell, axis);
    let group = groups.get(key);
    if (group === undefined) groups.set(key, (group = emptyCellTotals()));
    addCell(group, cell);
  }
  return [...groups]
    .sort((a, b) => b[1].totalTokens - a[1].totalTokens || a[0].localeCompare(b[0]))
    .map(([key]) => key);
}

export interface StackedSeries {
  readonly key: string;
  /** 每个时间桶里的值,顺序同 `buckets`。 */
  readonly values: ReadonlyArray<number>;
  /** 每个时间桶里的合计,tooltip 要显示详情。 */
  readonly totals: ReadonlyArray<CellTotals>;
  readonly total: CellTotals;
}

/** 按时间加总整根柱子。空桶参与均值；只有未定价用量的桶不能显示成零美元。 */
export function bucketStats(stacks: ReadonlyArray<StackedSeries>, metric: Metric) {
  const amounts: Array<number | null> = [];
  let sum = 0;
  let peakIndex = -1;
  let peak: number | null = null;
  const count = stacks[0]?.totals.length ?? 0;
  for (let index = 0; index < count; index++) {
    const total = emptyCellTotals();
    for (const stack of stacks) addCell(total, stack.totals[index]!);
    const amount = metricValue(total, metric);
    amounts.push(amount);
    if (amount === null || !total.totalTokens) continue;
    sum += amount;
    if (peak === null || amount > peak) {
      peakIndex = index;
      peak = amount;
    }
  }
  return { amounts, peakIndex, peak, average: peak === null ? null : sum / count };
}

/** 堆叠柱状图的数据:每个维度取值一个系列,每个时间桶一根柱子。系列按总量从多到少。 */
export function stackSeries(
  series: Pick<UsageSeries, "buckets" | "cells">,
  dimension: Dimension,
  metric: Metric,
): StackedSeries[] {
  const index = new Map(series.buckets.map((bucket, at) => [bucket, at]));
  const perKey = new Map<string, CellTotals[]>();
  for (const cell of series.cells) {
    const at = index.get(cell.bucket);
    if (at === undefined) continue;
    const key = axisKey(cell, dimension);
    let row = perKey.get(key);
    if (row === undefined) {
      row = series.buckets.map(emptyCellTotals);
      perKey.set(key, row);
    }
    addCell(row[at]!, cell);
  }
  return [...perKey]
    .map(([key, totals]) => {
      const total = emptyCellTotals();
      for (const item of totals) addCell(total, item);
      return { key, totals, total, values: totals.map((item) => cellMetric(item, metric)) };
    })
    .sort(
      (a, b) =>
        cellMetric(b.total, metric) - cellMetric(a.total, metric) || a.key.localeCompare(b.key),
    );
}

export const PIVOT_MEASURES = [
  "total",
  "input",
  "cacheRead",
  "cacheWrite",
  "output",
  "cacheHit",
] as const;
export type PivotMeasure = (typeof PIVOT_MEASURES)[number];

/** 透视图一格显示的值;没有数据(或金额全是未定价)是 null。 */
export function pivotValue(
  totals: CellTotals,
  measure: PivotMeasure,
  metric: Metric,
): number | null {
  switch (measure) {
    case "total":
      return totals.totalTokens === 0 ? null : metricValue(totals, metric);
    case "cacheHit":
      return cacheHitRate(totals);
    default:
      return totals[measure];
  }
}

/** 横轴时间桶的标签:小时 `08:00`、天 `12-08`、月 `2026-12`、年 `2026`。 */
export function bucketLabel(bucket: string, granularity: Granularity, full = false): string {
  switch (granularity) {
    case "hour":
      return full ? `${bucket.slice(0, 10)} ${bucket.slice(11)}:00` : `${bucket.slice(11)}:00`;
    case "day":
      return full ? bucket : bucket.slice(5);
    default:
      return bucket;
  }
}
