import * as Schema from "effect/Schema";

// 用量统计的 RPC 数据形状。统计的口径和代码在 apps/server/src/usage 与 packages/usage。

const Count = Schema.Number;

export const UsageTotals = Schema.Struct({
  turns: Count,
  input: Count,
  cacheRead: Count,
  cacheWrite: Count,
  output: Count,
  /** `output` 的子集,只用于展示。 */
  reasoning: Count,
  /** input + cacheRead + cacheWrite + output。 */
  totalTokens: Count,
  /** 已知价的部分合计(美元):agent 报的加上按价目表估算的。 */
  costUsd: Count,
  /** `costUsd` 里估算的部分。 */
  estimatedCostUsd: Count,
  /** 查不到价(或没记到模型)的回合的 token,不在 `costUsd` 里。 */
  unpricedTokens: Count,
});
export type UsageTotals = typeof UsageTotals.Type;

/** `key` 为 null 的是"未知"(没记到项目或模型)。 */
export const UsageGroup = Schema.Struct({
  ...UsageTotals.fields,
  key: Schema.NullOr(Schema.String),
});
export type UsageGroup = typeof UsageGroup.Type;

/**
 * 最细的统计格子:一个时间桶里某 agent × 模型 × 项目的用量(界面按任意维度叠加或做透视)。
 * `modelId` / `projectId` 为 "" 表示"未知"。不含回合数:一个回合用了几个模型时回合数不能相加。
 */
export const UsageSeriesCell = Schema.Struct({
  /** 客户端时区的时间桶:hour `YYYY-MM-DDTHH`、day `YYYY-MM-DD`、month `YYYY-MM`、year `YYYY`。 */
  bucket: Schema.String,
  agentId: Schema.String,
  modelId: Schema.String,
  projectId: Schema.String,
  input: Count,
  cacheRead: Count,
  cacheWrite: Count,
  output: Count,
  reasoning: Count,
  totalTokens: Count,
  costUsd: Count,
  estimatedCostUsd: Count,
  unpricedTokens: Count,
});
export type UsageSeriesCell = typeof UsageSeriesCell.Type;

export const UsageSeries = Schema.Struct({
  /** 横轴粒度,服务端按范围选:一天 hour、三个月以内 day、两年以内 month、更长 year。 */
  granularity: Schema.Literals(["hour", "day", "month", "year"]),
  /** 范围内连续的时间桶(含没有用量的)。 */
  buckets: Schema.Array(Schema.String),
  cells: Schema.Array(UsageSeriesCell),
});
export type UsageSeries = typeof UsageSeries.Type;

/**
 * `agentIds` / `projectIds` / `modelIds` 不给 = 全选;给了就只算这些。项目和模型里的 "" 表示"未知"。
 * `tzOffsetMinutes` = 客户端本地时间减 UTC(东八区 480):按天分桶用。
 */
export const UsageSummaryParams = Schema.Struct({
  from: Schema.Number,
  to: Schema.Number,
  tzOffsetMinutes: Schema.Number,
  agentIds: Schema.optionalKey(Schema.Array(Schema.String)),
  projectIds: Schema.optionalKey(Schema.Array(Schema.String)),
  modelIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type UsageSummaryParams = typeof UsageSummaryParams.Type;

const UsageContext = Schema.Struct({
  totals: UsageTotals,
  /** 筛选项:库里出现过的全部取值(不受当前筛选和时间范围影响,筛选条才稳定)。 */
  filters: Schema.Struct({
    agents: Schema.Array(Schema.String),
    models: Schema.Array(Schema.String),
    projects: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        /** 项目已被彻底删除时没有名字。 */
        name: Schema.NullOr(Schema.String),
        removed: Schema.Boolean,
      }),
    ),
  }),
  /** 最早、最晚一条记录的时间;还没有记录就是 null。界面据此写"统计起始于…"。 */
  coverage: Schema.Struct({
    first: Schema.NullOr(Schema.Number),
    last: Schema.NullOr(Schema.Number),
  }),
});
export const UsageSummaryResult = Schema.Struct({
  ...UsageContext.fields,
  series: UsageSeries,
  byAgent: Schema.Array(UsageGroup),
  byModel: Schema.Array(UsageGroup),
  byProject: Schema.Array(UsageGroup),
});
export type UsageSummaryResult = typeof UsageSummaryResult.Type;

export const UsagePatternsResult = Schema.Struct({
  ...UsageContext.fields,
  from: Schema.String,
  to: Schema.String,
  /** 只发有记录的日子,空白由日历补齐。 */
  days: Schema.Array(
    Schema.Struct({
      ...UsageTotals.fields,
      date: Schema.String,
      agents: Schema.Array(UsageGroup),
    }),
  ),
  longest: Count,
  /** 截至范围末日的连续活跃天数。 */
  streak: Count,
  hours: Schema.Array(
    Schema.Struct({
      ...UsageTotals.fields,
      agent: Schema.Array(UsageGroup),
      model: Schema.Array(UsageGroup),
      project: Schema.Array(UsageGroup),
    }),
  ),
  /** 周一到周日。count 是范围内该星期几的总天数,小时值是合计。 */
  week: Schema.Array(Schema.Struct({ count: Count, hours: Schema.Array(UsageTotals) })),
});
export type UsagePatternsResult = typeof UsagePatternsResult.Type;
