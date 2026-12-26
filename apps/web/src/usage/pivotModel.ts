import type { UsageSeries } from "@zulv/contracts";
import type { Metric } from "./usageFormat.ts";
import {
  addCell,
  axisKey,
  bucketLabel,
  emptyCellTotals,
  pivotValue,
  rankKeys,
  type Axis,
  type CellTotals,
  type PivotMeasure,
} from "./usageSeries.ts";

export const PIVOT_AXES: ReadonlyArray<Axis> = ["agent", "model", "project", "time"];

export interface PivotConfig {
  /** 行维度,1–2 个:第二个是第一个下面的次级分组。 */
  readonly rows: ReadonlyArray<Axis>;
  /** 列维度,0–2 个;没有就只有一列。 */
  readonly columns: ReadonlyArray<Axis>;
  readonly measure: PivotMeasure;
}

export const DEFAULT_PIVOT: PivotConfig = { rows: ["agent"], columns: ["model"], measure: "total" };

/** 四个下拉:行、行的次级、列、列的次级。 */
export type PivotSlot = "row" | "rowSub" | "column" | "columnSub";
const SLOTS: ReadonlyArray<PivotSlot> = ["row", "rowSub", "column", "columnSub"];

const slotsOf = (config: PivotConfig): Array<Axis | null> => [
  config.rows[0] ?? null,
  config.rows[1] ?? null,
  config.columns[0] ?? null,
  config.columns[1] ?? null,
];

const fromSlots = (slots: ReadonlyArray<Axis | null>, measure: PivotMeasure): PivotConfig => ({
  rows: slots.slice(0, 2).filter((axis): axis is Axis => axis !== null),
  columns: slots.slice(2).filter((axis): axis is Axis => axis !== null),
  measure,
});

/**
 * 给某个下拉选一个维度(null = 不要)。同一个维度只能出现一次:选了别处在用的,两处互换;
 * 次级没有主级时上提;行至少留一个。
 */
export function setPivotSlot(
  config: PivotConfig,
  slot: PivotSlot,
  value: Axis | null,
): PivotConfig {
  const slots = slotsOf(config);
  const at = SLOTS.indexOf(slot);
  const previous = slots[at] ?? null;
  const other = value === null ? -1 : slots.indexOf(value);
  if (other >= 0 && other !== at) slots[other] = previous;
  slots[at] = value;
  for (const primary of [0, 2]) {
    if (slots[primary] === null) {
      slots[primary] = slots[primary + 1] ?? null;
      slots[primary + 1] = null;
    }
  }
  if (slots[0] === null) slots[0] = PIVOT_AXES.find((axis) => !slots.includes(axis)) ?? previous;
  return fromSlots(slots, config.measure);
}

/** 行列对调(没有列维度时不动)。 */
export const swapPivotAxes = (config: PivotConfig): PivotConfig =>
  config.columns.length === 0 ? config : { ...config, rows: config.columns, columns: config.rows };

/** VTable 的一条记录:每个维度是显示名,其余是格子的用量(同一格的多条记录由聚合相加)。 */
export type PivotRecord = Record<string, string | number>;

export interface PivotData {
  readonly records: PivotRecord[];
  /** 各维度的取值顺序(显示名),VTable 据此排序表头。 */
  readonly order: Record<Axis, string[]>;
  /** 显示名换回键(表头的图标按键取)。 */
  readonly keys: Record<Axis, ReadonlyMap<string, string>>;
}

/**
 * 把格子换成 VTable 的记录。维度取值用显示名;不同的键显示名相同时(两个同名项目)加上键的前几位区分,
 * 否则它们会在表头里被合成一行。
 */
export function buildPivotData(
  series: Pick<UsageSeries, "buckets" | "cells" | "granularity">,
  labelOf: (axis: Exclude<Axis, "time">, key: string) => string,
): PivotData {
  const names = {} as Record<Axis, Map<string, string>>;
  const order = {} as Record<Axis, string[]>;
  const keysByName = {} as Record<Axis, Map<string, string>>;
  for (const axis of ["agent", "model", "project", "time"] as const) {
    const map = new Map<string, string>();
    const taken = new Set<string>();
    const keys = rankKeys(series, axis);
    for (const key of keys) {
      const base =
        axis === "time" ? bucketLabel(key, series.granularity, true) : labelOf(axis, key);
      const label = taken.has(base) ? `${base} (${key.slice(0, 8)})` : base;
      taken.add(label);
      map.set(key, label);
    }
    names[axis] = map;
    order[axis] = keys.map((key) => map.get(key)!);
    keysByName[axis] = new Map(keys.map((key) => [map.get(key)!, key]));
  }
  const records = series.cells.map((cell): PivotRecord => ({
    agent: names.agent.get(axisKey(cell, "agent"))!,
    model: names.model.get(axisKey(cell, "model"))!,
    project: names.project.get(axisKey(cell, "project"))!,
    time: names.time.get(axisKey(cell, "time"))!,
    input: cell.input,
    cacheRead: cell.cacheRead,
    cacheWrite: cell.cacheWrite,
    output: cell.output,
    reasoning: cell.reasoning,
    totalTokens: cell.totalTokens,
    costUsd: cell.costUsd,
    estimatedCostUsd: cell.estimatedCostUsd,
    unpricedTokens: cell.unpricedTokens,
  }));
  return { records, order, keys: keysByName };
}

/** VTable 的自定义聚合:把一组记录相加,再按度量取值;没有数据(或金额全是未定价)是 null。 */
export function aggregatePivot(
  records: ReadonlyArray<PivotRecord>,
  measure: PivotMeasure,
  metric: Metric,
): number | null {
  const sum = emptyCellTotals();
  for (const record of records) addCell(sum, record as unknown as CellTotals);
  return pivotValue(sum, measure, metric);
}
