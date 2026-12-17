import { costOfUsage, normalizeModelId } from "./pricing.ts";
import type {
  ModelPricing,
  UsageDay,
  UsageGroup,
  UsageRecord,
  UsageSummary,
  UsageTotals,
} from "./types.ts";

interface MutableTotals {
  turns: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  totalTokens: number;
  costUsd: number;
  estimatedCostUsd: number;
  unpricedTokens: number;
}

const empty = (): MutableTotals => ({
  turns: 0,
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

export const emptyUsageTotals = (): UsageTotals => empty();

/** 统计里的模型维度的键:规整过的模型名;没记到模型是 null。 */
export const usageModelKey = (record: Pick<UsageRecord, "modelId">): string | null =>
  record.modelId === null || record.modelId.trim() === "" ? null : normalizeModelId(record.modelId);

const DAY_MS = 86_400_000;

/** `tzOffsetMinutes` = 本地时间减 UTC(东八区是 480,和 `-new Date().getTimezoneOffset()` 一致)。 */
export function usageDateKey(timestampMs: number, tzOffsetMinutes: number): string {
  return new Date(timestampMs + tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

export interface SummarizeUsageOptions {
  readonly tzOffsetMinutes?: number;
  /** 给了就把 byDay 补成从 from 到 to 的连续日期(没有用量的日子是 0),图表不用自己补。 */
  readonly fill?: { readonly from: number; readonly to: number };
  readonly resolvePricing?: ((model: string) => ModelPricing | null) | undefined;
}

function add(target: MutableTotals, record: UsageRecord, cost: ReturnType<typeof costOfUsage>) {
  const total = record.input + record.cacheRead + record.cacheWrite + record.output;
  target.turns += 1;
  target.input += record.input;
  target.cacheRead += record.cacheRead;
  target.cacheWrite += record.cacheWrite;
  target.output += record.output;
  target.reasoning += record.reasoning;
  target.totalTokens += total;
  if (cost.kind === "unpriced") target.unpricedTokens += total;
  else {
    target.costUsd += cost.usd;
    if (cost.kind === "estimated") target.estimatedCostUsd += cost.usd;
  }
}

function groupBy(
  map: Map<string | null, MutableTotals>,
  key: string | null,
  record: UsageRecord,
  cost: ReturnType<typeof costOfUsage>,
) {
  let bucket = map.get(key);
  if (bucket === undefined) map.set(key, (bucket = empty()));
  add(bucket, record, cost);
}

const byTokensDesc = (a: UsageGroup, b: UsageGroup) => b.totalTokens - a.totalTokens;
const toGroups = (map: Map<string | null, MutableTotals>): UsageGroup[] =>
  Array.from(map, ([key, totals]) => ({ key, ...totals })).sort(byTokensDesc);

/** 把用量记录按天和 agent / 模型 / 项目汇总。纯函数。金额只在这里算,库里不存。 */
export function summarizeUsage(
  records: ReadonlyArray<UsageRecord>,
  options: SummarizeUsageOptions = {},
): UsageSummary {
  const tz = options.tzOffsetMinutes ?? 0;
  const totals = empty();
  const days = new Map<string, MutableTotals>();
  const agents = new Map<string | null, MutableTotals>();
  const models = new Map<string | null, MutableTotals>();
  const projects = new Map<string | null, MutableTotals>();
  for (const record of records) {
    const cost = costOfUsage(record, record.modelId, record.costUsd, options.resolvePricing);
    add(totals, record, cost);
    const date = usageDateKey(record.recordedAt, tz);
    let day = days.get(date);
    if (day === undefined) days.set(date, (day = empty()));
    add(day, record, cost);
    groupBy(agents, record.agentId, record, cost);
    groupBy(models, usageModelKey(record), record, cost);
    groupBy(projects, record.projectId, record, cost);
  }
  if (options.fill !== undefined) {
    const first = Date.parse(`${usageDateKey(options.fill.from, tz)}T00:00:00Z`);
    const last = Date.parse(`${usageDateKey(options.fill.to, tz)}T00:00:00Z`);
    // 防止"全部"这类很早的起点把图表撑成几千天:最多补 400 天
    for (let at = Math.max(first, last - 400 * DAY_MS); at <= last; at += DAY_MS) {
      const date = new Date(at).toISOString().slice(0, 10);
      if (!days.has(date)) days.set(date, empty());
    }
  }
  const byDay: UsageDay[] = Array.from(days, ([date, value]) => ({ date, ...value })).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  return {
    totals,
    byDay,
    byAgent: toGroups(agents),
    byModel: toGroups(models),
    byProject: toGroups(projects),
  };
}

/** 缓存命中率:缓存读 /(输入 + 缓存读 + 缓存写);没有输入是 null。 */
export function cacheHitRate(totals: UsageTotals): number | null {
  const denominator = totals.input + totals.cacheRead + totals.cacheWrite;
  return denominator === 0 ? null : totals.cacheRead / denominator;
}
