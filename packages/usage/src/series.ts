import { costOfUsage } from "./pricing.ts";
import { usageDateKey, usageModelName } from "./summarize.ts";
import type { ModelPricing, UsageRecord, UsageSeries, UsageSeriesCell } from "./types.ts";

export type UsageGranularity = UsageSeries["granularity"];

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const DAY_MS = 86_400_000;
/** 防止"全部"这类很早的起点把图表撑成几千个桶。 */
const MAX_BUCKETS = 400;
const MAX_DAY_BUCKETS = 92;
const MAX_MONTH_BUCKETS = 24;

/**
 * 时间桶的键(客户端时区):hour `YYYY-MM-DDTHH`、day `YYYY-MM-DD`、month `YYYY-MM`、year `YYYY`。
 * `tzOffsetMinutes` = 本地时间减 UTC。
 */
export function usageBucketKey(
  timestampMs: number,
  tzOffsetMinutes: number,
  granularity: UsageGranularity,
): string {
  const iso = new Date(timestampMs + tzOffsetMinutes * 60_000).toISOString();
  switch (granularity) {
    case "hour":
      return iso.slice(0, 13);
    case "day":
      return iso.slice(0, 10);
    case "month":
      return iso.slice(0, 7);
    case "year":
      return iso.slice(0, 4);
  }
}

const monthIndex = (key: string): number =>
  Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;

/**
 * 按范围挑横轴粒度:一天 → 每小时;三个月以内 → 每天;两年以内 → 每月;更长 → 每年。
 * 范围按客户端时区的日历日算。
 */
export function chooseGranularity(
  from: number,
  to: number,
  tzOffsetMinutes: number,
): UsageGranularity {
  const first = usageDateKey(from, tzOffsetMinutes);
  const last = usageDateKey(to, tzOffsetMinutes);
  const days = (Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY_MS + 1;
  if (days <= 1) return "hour";
  if (days <= MAX_DAY_BUCKETS) return "day";
  return monthIndex(last) - monthIndex(first) + 1 <= MAX_MONTH_BUCKETS ? "month" : "year";
}

/** 范围内连续的桶(没有用量的也在),横轴据此补零。小时桶是 `from` 所在那天的 24 小时。 */
export function usageBuckets(
  from: number,
  to: number,
  tzOffsetMinutes: number,
  granularity: UsageGranularity,
): string[] {
  const first = usageDateKey(from, tzOffsetMinutes);
  const last = usageDateKey(to, tzOffsetMinutes);
  const keys: string[] = [];
  switch (granularity) {
    case "hour":
      for (let hour = 0; hour < 24; hour++) keys.push(`${first}T${String(hour).padStart(2, "0")}`);
      break;
    case "day": {
      const end = Date.parse(`${last}T00:00:00Z`);
      for (let at = Date.parse(`${first}T00:00:00Z`); at <= end; at += DAY_MS) {
        keys.push(new Date(at).toISOString().slice(0, 10));
      }
      break;
    }
    case "month": {
      const end = monthIndex(last);
      for (let index = monthIndex(first); index <= end; index++) {
        keys.push(`${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`);
      }
      break;
    }
    case "year":
      for (let year = Number(first.slice(0, 4)); year <= Number(last.slice(0, 4)); year++) {
        keys.push(String(year));
      }
      break;
  }
  return keys.slice(-MAX_BUCKETS);
}

export interface SummarizeSeriesOptions {
  readonly tzOffsetMinutes: number;
  readonly granularity: UsageGranularity;
  readonly resolvePricing?: ((model: string) => ModelPricing | null) | undefined;
  /** 同 `SummarizeUsageOptions.modelKeyOf`。 */
  readonly modelKeyOf?: ((record: UsageRecord) => string | null) | undefined;
}

/**
 * 按 时间桶 × agent × 模型 × 项目 汇总成最细的格子,界面再按任意维度叠加或做透视。
 * 模型、项目为 "" 表示"未知"。格子里不含回合数:一个回合用了几个模型时回合数不能相加。
 */
export function summarizeUsageCells(
  records: ReadonlyArray<UsageRecord>,
  options: SummarizeSeriesOptions,
): UsageSeriesCell[] {
  const cells = new Map<string, Mutable<UsageSeriesCell>>();
  for (const record of records) {
    const bucket = usageBucketKey(record.recordedAt, options.tzOffsetMinutes, options.granularity);
    const modelId = (options.modelKeyOf ?? usageModelName)(record) ?? "";
    const projectId = record.projectId ?? "";
    const key = JSON.stringify([bucket, record.agentId, modelId, projectId]);
    let cell = cells.get(key);
    if (cell === undefined) {
      cell = {
        bucket,
        agentId: record.agentId,
        modelId,
        projectId,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        reasoning: 0,
        totalTokens: 0,
        costUsd: 0,
        estimatedCostUsd: 0,
        unpricedTokens: 0,
      };
      cells.set(key, cell);
    }
    const total = record.input + record.cacheRead + record.cacheWrite + record.output;
    const cost = costOfUsage(record, record.modelId, record.costUsd, options.resolvePricing);
    cell.input += record.input;
    cell.cacheRead += record.cacheRead;
    cell.cacheWrite += record.cacheWrite;
    cell.output += record.output;
    cell.reasoning += record.reasoning;
    cell.totalTokens += total;
    if (cost.kind === "unpriced") cell.unpricedTokens += total;
    else {
      cell.costUsd += cost.usd;
      if (cost.kind === "estimated") cell.estimatedCostUsd += cost.usd;
    }
  }
  return [...cells.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
}
