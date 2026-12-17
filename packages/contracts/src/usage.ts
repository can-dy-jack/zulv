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

export const UsageDay = Schema.Struct({ ...UsageTotals.fields, date: Schema.String });
export type UsageDay = typeof UsageDay.Type;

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

export const UsageSummaryResult = Schema.Struct({
  totals: UsageTotals,
  byDay: Schema.Array(UsageDay),
  byAgent: Schema.Array(UsageGroup),
  byModel: Schema.Array(UsageGroup),
  byProject: Schema.Array(UsageGroup),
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
export type UsageSummaryResult = typeof UsageSummaryResult.Type;
