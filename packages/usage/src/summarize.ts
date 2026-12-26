import { costOfUsage, normalizeModelId } from "./pricing.ts";
import type {
  ModelPricing,
  UsageDay,
  UsageGroup,
  UsageModelGroup,
  UsageRecord,
  UsageSummary,
  UsageTotals,
} from "./types.ts";

interface MutableTotals {
  /** 回合数:同一个 run 按模型拆成几行也只算一次,所以汇总时才由 `runs` 填。 */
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

/** 累加中的一桶:`runs` 记下算进来的 run,回合数按它去重。 */
interface Bucket extends MutableTotals {
  readonly runs: Set<string>;
}

const emptyTotals = (): MutableTotals => ({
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

const empty = (): Bucket => ({ ...emptyTotals(), runs: new Set() });

export const emptyUsageTotals = (): UsageTotals => emptyTotals();

/** 规整过的模型名(见 `normalizeModelId`),带渠道前缀;没记到模型是 null。点数按它分组:前缀是计费方。 */
export const usageModelKey = (record: Pick<UsageRecord, "modelId">): string | null =>
  record.modelId === null || record.modelId.trim() === "" ? null : normalizeModelId(record.modelId);

/** 自动路由、默认这类不是具体模型,去掉前缀会把不同渠道的混成一个。 */
const UNSPECIFIC_NAMES: ReadonlySet<string> = new Set(["auto", "default"]);

/**
 * token 用量按模型分组用的名字:再去掉渠道前缀(`opencode-go/x`、`openrouter/google/x` → `x`),
 * 同一个模型经不同渠道、不同 agent 用的算在一起。带日期的名字是不同版本(价格可能不同),保持分开。
 */
export const usageModelName = (record: Pick<UsageRecord, "modelId">): string | null => {
  const key = usageModelKey(record);
  if (key === null) return null;
  const tail = key.slice(key.lastIndexOf("/") + 1);
  return tail === "" || UNSPECIFIC_NAMES.has(tail) ? key : tail;
};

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
  /** 模型按什么分组:默认 `usageModelName`;点数传 `usageModelKey`,保留前缀。 */
  readonly modelKeyOf?: ((record: UsageRecord) => string | null) | undefined;
}

function add(target: Bucket, record: UsageRecord, cost: ReturnType<typeof costOfUsage>) {
  const total = record.input + record.cacheRead + record.cacheWrite + record.output;
  target.runs.add(record.runId);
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
  map: Map<string | null, Bucket>,
  key: string | null,
  record: UsageRecord,
  cost: ReturnType<typeof costOfUsage>,
) {
  let bucket = map.get(key);
  if (bucket === undefined) map.set(key, (bucket = empty()));
  add(bucket, record, cost);
}

const finish = ({ runs, ...totals }: Bucket): MutableTotals => ({ ...totals, turns: runs.size });
const byTokensDesc = (a: UsageGroup, b: UsageGroup) => b.totalTokens - a.totalTokens;
const toGroups = (map: Map<string | null, Bucket>): UsageGroup[] =>
  Array.from(map, ([key, bucket]) => ({ key, ...finish(bucket) })).sort(byTokensDesc);

/**
 * 把用量记录按天和 agent / 模型 / 项目汇总。纯函数。金额只在这里算,库里不存。
 * 一个 run 可以有好几条记录(每个模型一条):token 和金额逐条加,回合数按 `runId` 去重。
 */
export function summarizeUsage(
  records: ReadonlyArray<UsageRecord>,
  options: SummarizeUsageOptions = {},
): UsageSummary {
  const tz = options.tzOffsetMinutes ?? 0;
  const modelKeyOf = options.modelKeyOf ?? usageModelName;
  const totals = empty();
  const days = new Map<string, Bucket>();
  const agents = new Map<string | null, Bucket>();
  const models = new Map<string | null, Bucket>();
  // 每个模型分组里再按 (agent, 原来记的名字) 分,界面上能看出合进了哪些
  const modelSources = new Map<string | null, Map<string | null, Bucket>>();
  const projects = new Map<string | null, Bucket>();
  for (const record of records) {
    const cost = costOfUsage(record, record.modelId, record.costUsd, options.resolvePricing);
    add(totals, record, cost);
    const date = usageDateKey(record.recordedAt, tz);
    let day = days.get(date);
    if (day === undefined) days.set(date, (day = empty()));
    add(day, record, cost);
    groupBy(agents, record.agentId, record, cost);
    const model = modelKeyOf(record);
    groupBy(models, model, record, cost);
    let sources = modelSources.get(model);
    if (sources === undefined) modelSources.set(model, (sources = new Map()));
    groupBy(sources, JSON.stringify([record.agentId, usageModelKey(record)]), record, cost);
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
  const byDay: UsageDay[] = Array.from(days, ([date, bucket]) => ({
    date,
    ...finish(bucket),
  })).sort((a, b) => a.date.localeCompare(b.date));
  return {
    totals: finish(totals),
    byDay,
    byAgent: toGroups(agents),
    byModel: toGroups(models).map((group): UsageModelGroup => ({
      ...group,
      sources: toGroups(modelSources.get(group.key)!).map(({ key, ...source }) => {
        const [agentId, model] = JSON.parse(key!) as [string, string | null];
        return { ...source, agentId, model };
      }),
    })),
    byProject: toGroups(projects),
  };
}

/** 仅使用规律视图需要这些分组。按小时分别汇总三个维度,不展开全年逐小时的笛卡尔积。 */
export function summarizePatterns(
  records: ReadonlyArray<UsageRecord>,
  options: SummarizeUsageOptions & { readonly from: number; readonly to: number },
) {
  const tz = options.tzOffsetMinutes ?? 0;
  const modelKeyOf = options.modelKeyOf ?? usageModelName;
  const totals = empty();
  const groups = () => new Map<string | null, Bucket>();
  const days = new Map<string, { total: Bucket; agents: ReturnType<typeof groups> }>();
  const hours = Array.from({ length: 24 }, () => ({
    total: empty(),
    agent: groups(),
    model: groups(),
    project: groups(),
  }));
  const week = Array.from({ length: 7 }, () => Array.from({ length: 24 }, empty));
  for (const record of records) {
    const local = new Date(record.recordedAt + tz * 60_000);
    const date = local.toISOString().slice(0, 10);
    const hour = local.getUTCHours();
    const slot = hours[hour]!;
    const cost = costOfUsage(record, record.modelId, record.costUsd, options.resolvePricing);
    let day = days.get(date);
    if (!day) days.set(date, (day = { total: empty(), agents: groups() }));
    add(totals, record, cost);
    add(day.total, record, cost);
    groupBy(day.agents, record.agentId, record, cost);
    add(week[(local.getUTCDay() + 6) % 7]![hour]!, record, cost);
    add(slot.total, record, cost);
    groupBy(slot.agent, record.agentId, record, cost);
    groupBy(slot.model, modelKeyOf(record), record, cost);
    groupBy(slot.project, record.projectId, record, cost);
  }
  const from = usageDateKey(options.from, tz);
  const to = usageDateKey(options.to, tz);
  const first = Date.parse(from);
  const length = Math.max(0, (Date.parse(to) - first) / DAY_MS + 1);
  const mondayIndex = (new Date(first).getUTCDay() + 6) % 7;
  let previous = -Infinity;
  let longest = 0;
  let streak = 0;
  const calendar = [...days]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, day]) => {
      const time = Date.parse(date);
      streak = time - previous === DAY_MS ? streak + 1 : 1;
      longest = Math.max(longest, streak);
      previous = time;
      return { date, ...finish(day.total), agents: toGroups(day.agents) };
    });
  return {
    totals: finish(totals),
    from,
    to,
    days: calendar,
    longest,
    streak: previous === Date.parse(to) ? streak : 0,
    hours: hours.map(({ total, agent, model, project }) => ({
      ...finish(total),
      agent: toGroups(agent),
      model: toGroups(model),
      project: toGroups(project),
    })),
    // 周一开始。分母包含没有用量的日期,不能只按活跃天数平均。
    week: week.map((row, index) => ({
      count: Math.floor(length / 7) + ((index - mondayIndex + 7) % 7 < length % 7 ? 1 : 0),
      hours: row.map(finish),
    })),
  };
}

/** 缓存命中率:缓存读 /(输入 + 缓存读 + 缓存写);没有输入是 null。 */
export function cacheHitRate(totals: UsageTotals): number | null {
  const denominator = totals.input + totals.cacheRead + totals.cacheWrite;
  return denominator === 0 ? null : totals.cacheRead / denominator;
}
