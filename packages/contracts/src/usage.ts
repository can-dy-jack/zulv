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

/** 合进同一个模型分组的一项来源:哪个 agent 用的,原来记的名字(带渠道前缀;null = 没记到模型)。 */
export const UsageModelSource = Schema.Struct({
  ...UsageTotals.fields,
  agentId: Schema.String,
  model: Schema.NullOr(Schema.String),
});
export type UsageModelSource = typeof UsageModelSource.Type;

export const UsageModelGroup = Schema.Struct({
  ...UsageGroup.fields,
  sources: Schema.Array(UsageModelSource),
});
export type UsageModelGroup = typeof UsageModelGroup.Type;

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
  /**
   * 统计哪类用量:`tokens`(默认)是报 token 的 agent;`credits` 是只报点数的(Kiro),这时结果里的
   * "token"字段装的是点数(`input` = 点数,其余为 0),金额是点数 × 每点价格(估算),模型是 `<provider>/<模型>`。
   */
  source: Schema.optionalKey(Schema.Literals(["tokens", "credits"])),
});
export type UsageSummaryParams = typeof UsageSummaryParams.Type;

/** 范围内经 zulv 跑完过回合、但没有 token 记录的 agent。原因由客户端按 `capabilities.usageReporting` 区分。 */
export const UsageUncountedAgent = Schema.Struct({
  agentId: Schema.String,
  /** 这段时间记到了点数(在按 Credits 计费的页面里统计)。 */
  credits: Schema.Boolean,
});
export type UsageUncountedAgent = typeof UsageUncountedAgent.Type;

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
  /** 只看时间范围,不受筛选影响;只在 `source` 为 `tokens` 时给。 */
  uncounted: Schema.optionalKey(Schema.Array(UsageUncountedAgent)),
});
/** 同样的筛选下按点数计费那部分折算的金额(只在 `source` 为 `tokens` 时给,主页面的总金额据此决定加不加)。 */
export const UsageCreditTotals = Schema.Struct({
  /** 库里有没有过点数记录(决定要不要显示入口)。 */
  available: Schema.Boolean,
  credits: Count,
  /** 点数 × 每点价格(估算)。 */
  costUsd: Count,
  turns: Count,
});
export type UsageCreditTotals = typeof UsageCreditTotals.Type;

export const UsageSummaryResult = Schema.Struct({
  ...UsageContext.fields,
  series: UsageSeries,
  byAgent: Schema.Array(UsageGroup),
  byModel: Schema.Array(UsageModelGroup),
  byProject: Schema.Array(UsageGroup),
  credits: Schema.optionalKey(UsageCreditTotals),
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

/**
 * 上下文里各部分占了多少(只用 agent 给的精确数据,目前只有 Claude 的 `/context`)。
 * `key` 是已知分类的 id,认不出来的分类是 null,界面直接显示 `label`(agent 原文)。
 */
export const ContextCategoryKey = Schema.Literals([
  "systemPrompt",
  "systemTools",
  "deferredTools",
  "mcpTools",
  "customAgents",
  "memoryFiles",
  "skills",
  "messages",
]);
export type ContextCategoryKey = typeof ContextCategoryKey.Type;

export const ContextBreakdown = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({
      key: Schema.NullOr(ContextCategoryKey),
      label: Schema.String,
      tokens: Count,
    }),
  ),
  used: Count,
  size: Schema.NullOr(Count),
  /** 剩余空间;agent 没写就没有。 */
  free: Schema.optionalKey(Count),
  /** 为自动压缩预留的部分(算在剩余空间之外)。 */
  reserved: Schema.optionalKey(Count),
  model: Schema.optionalKey(Schema.String),
  /** 探测时刻(毫秒)。 */
  measuredAt: Count,
  agentId: Schema.String,
});
export type ContextBreakdown = typeof ContextBreakdown.Type;

/**
 * 对话详情里的"上下文与用量":整个线程(所有 agent、所有会话)的 token、费用和用时。
 * token 来自 `usage_records`(只有上报用量的 agent 才有),用时来自 `run_metrics`(上线后才记)。
 */
/** 一种按点数计费的 Provider 每点折多少美元:`usd` 是现在用的(用户改过就是改的),`defaultUsd` 是官方价(不知道是 null)。 */
export const CreditRate = Schema.Struct({
  /** 预设 id(实例的 `base ?? id`,如 `kiro`)。 */
  provider: Schema.String,
  usd: Schema.NullOr(Count),
  defaultUsd: Schema.NullOr(Count),
  /** 用户改过。 */
  custom: Schema.Boolean,
});
export type CreditRate = typeof CreditRate.Type;
export const CreditRateList = Schema.Struct({ rates: Schema.Array(CreditRate) });
export type CreditRateList = typeof CreditRateList.Type;

/** 一笔点数(credits 这类 agent 自己的计费单位,不是美元)。 */
export const CreditAmount = Schema.Struct({
  amount: Count,
  /** agent 给的单数名(`credit`)。 */
  unit: Schema.String,
  /** 复数名(`credits`);agent 没给就没有。 */
  unitPlural: Schema.optionalKey(Schema.String),
});
export type CreditAmount = typeof CreditAmount.Type;

export const ThreadStats = Schema.Struct({
  tokens: Schema.Struct({
    input: Count,
    cacheRead: Count,
    cacheWrite: Count,
    output: Count,
    /** `output` 的子集。 */
    reasoning: Count,
    /** input + cacheRead + cacheWrite + output。 */
    total: Count,
    /** cacheRead / (input + cacheRead + cacheWrite);没有输入是 null。 */
    cacheHitRate: Schema.NullOr(Count),
    /** 有用量记录的回合数。 */
    turnsCounted: Count,
    byModel: Schema.Array(Schema.Struct({ model: Schema.NullOr(Schema.String), total: Count })),
  }),
  cost: Schema.Struct({
    /** reportedUsd + estimatedUsd。 */
    totalUsd: Count,
    /** agent 自报的(会话累计按回合做差)。 */
    reportedUsd: Count,
    /** 没有自报的回合按价目表估的。 */
    estimatedUsd: Count,
    /** 没有自报、也查不到价的 token。 */
    unpricedTokens: Count,
    /** 金额从哪来;一个回合都没算出金额是 null。 */
    source: Schema.NullOr(Schema.Literals(["reported", "estimated", "mixed"])),
  }),
  activity: Schema.Struct({
    /** 用户发起的回合(不含压缩、agent 自发的)。 */
    turns: Count,
    agentTurns: Count,
    compactions: Count,
    toolCalls: Count,
    /** 以下用时只算有计时的回合(`measuredTurns` 个)。 */
    durationMs: Count,
    modelMs: Count,
    toolMs: Count,
    waitMs: Count,
    /** 发出到第一个输出的平均时间(不算压缩回合)。 */
    avgFirstOutputMs: Schema.NullOr(Count),
    /** ≈ 输出 token / 模型用时(同时有用量和计时的回合)。 */
    outputTps: Schema.NullOr(Count),
    measuredTurns: Count,
    /** 线程里所有结束了的回合数(含上线前、没计时的)。 */
    finishedTurns: Count,
    measuredSince: Schema.NullOr(Count),
  }),
  /**
   * agent 自己报的点数消耗(现在只有 Kiro):合计和每个回合的,按单位分开;只算线程里还在的回合。
   * 没有 agent 报过就都是空的。
   */
  credits: Schema.Struct({
    total: Schema.Array(CreditAmount),
    byRun: Schema.Record(Schema.String, Schema.Array(CreditAmount)),
  }),
  breakdown: Schema.Struct({
    /** 现在能重新探测:线程有开着的会话,而且它的 agent 能报上下文构成。 */
    supported: Schema.Boolean,
    /** 最近一次探到的结果(存在库里,重启、会话关掉后还在);换了 agent 就不给。 */
    data: Schema.NullOr(ContextBreakdown),
    /** 缓存的结果比最近一个回合旧。 */
    stale: Schema.Boolean,
  }),
});
export type ThreadStats = typeof ThreadStats.Type;

/** 提示词词云:`days` 只统计最近这么多天里发的消息,不给就是全部。 */
export const PromptWordsParams = Schema.Struct({ days: Schema.optionalKey(Schema.Number) });
export type PromptWordsParams = typeof PromptWordsParams.Type;

export const PromptWord = Schema.Struct({
  word: Schema.String,
  /** 出现过这个词的提示词条数(同一条里出现多次只算一次)。 */
  count: Count,
});
export type PromptWord = typeof PromptWord.Type;

export const PromptWordsResult = Schema.Struct({
  /** 参与统计的提示词条数。 */
  prompts: Count,
  /** 不同的词一共多少个;`words` 只带排在前面的。 */
  distinct: Count,
  words: Schema.Array(PromptWord),
});
export type PromptWordsResult = typeof PromptWordsResult.Type;
