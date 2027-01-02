export type AgentQuotaStatus = "ok" | "unsupported" | "unauthenticated" | "error";

export type AgentQuotaAccountType = "subscription" | "apiKey" | "unknown";

/** 取额度的方式里成本高的那几种(界面按它写说明):terminalScreen = 在后台启动 agent 的终端界面、读它显示的用量面板。 */
export type QuotaMethod = "terminalScreen";

export type QuotaWindowId =
  | "goRolling"
  | "goWeekly"
  | "goMonthly"
  | "monthly"
  | "budget"
  | "onDemand"
  | "antigravityGeminiRolling"
  | "antigravityGeminiWeekly"
  | "antigravityThirdPartyRolling"
  | "antigravityThirdPartyWeekly"
  | "copilotPremium"
  | "copilotChat"
  | "copilotCompletions"
  | "clineFiveHour"
  | "clineWeekly"
  | "clineMonthly"
  | "kimiFiveHour"
  | "kimiWeekly"
  | "kimiMonthTotal"
  | "kimiMonthCode"
  | "minimaxFiveHour"
  | "minimaxWeekly"
  | "glmFiveHour"
  | "glmWeekly"
  | "glmMonthly"
  | "qoderPlan"
  | "qoderAddon"
  | "factoryFiveHour"
  | "factoryWeekly"
  | "factoryMonthly"
  | "factoryCoreFiveHour"
  | "factoryCoreWeekly"
  | "factoryCoreMonthly"
  | "claudeFiveHour"
  | "claudeWeekly"
  | "claudeModelWeekly"
  | "claudeExtraUsage"
  | "ompPassFiveHour"
  | "ompPassWeekly"
  | "ompPassMedia";

/** opencode Console 月度预算的口径。 */
export interface QuotaBudgetInfo {
  /** each:每位成员各自一份上限;combined:所有人的花费合在一起算一份。 */
  readonly scope: "each" | "combined";
  /** set:所列模型的花费合计;model:每个模型单独限额。 */
  readonly per: "set" | "model";
  /** all:所有模型和计费服务;models:只算 `models`、供应商或价格筛出来的。 */
  readonly coverage: "all" | "models";
  readonly shared: boolean;
  readonly picked: boolean;
  readonly vendors: ReadonlyArray<string>;
  /** 输入价(美元 / 百万 token)不低于它的模型才算。 */
  readonly inputPriceAtLeast: number | null;
  readonly models: ReadonlyArray<{ readonly name: string; readonly spent: number | null }>;
}

export interface QuotaWindow {
  readonly usedPercent: number;
  readonly windowDurationMins: number | null;
  /** Unix epoch seconds when this window resets, if provided by the backend. */
  readonly resetsAt: number | null;
  /** Unix epoch seconds when this window's credits expire (失效不重置,如赠送点数);界面优先于 resetsAt 显示。 */
  readonly expiresAt?: number | null;
  readonly label?: string | null;
  /** Credit-based quotas (e.g. Kiro): amount used and total allowance in this window. */
  readonly used?: number | null;
  readonly limit?: number | null;
  readonly id?: QuotaWindowId;
  /** `used` / `limit` 的单位:usd 是美元;不写是点数。 */
  readonly unit?: "usd";
  readonly limited?: boolean;
  /** 套餐之外的点数池(Kiro 的赠送点数、加购包):不是限制,是主窗口用完后还能接着用的量,各池可以相加。 */
  readonly bonus?: boolean;
  readonly budget?: QuotaBudgetInfo;
  /** 共用这份额度的模型(显示名;Antigravity 按模型组计额度)。 */
  readonly models?: ReadonlyArray<string>;
}

export interface QuotaCredits {
  readonly hasCredits: boolean;
  readonly unlimited: boolean;
  /** 已经格式化好的数字(`$0.4679`、`¥110.00`、`9.85 credits`),界面原样显示。 */
  readonly balance: string | null;
  /** `balance` 是钱还是点数:money 记「余额」,不写(点数/credits)记「点数」。 */
  readonly kind?: "money" | "credits";
}

/** 每日签到(CodeBuddy 国内版):签到活动开着才有。 */
export interface QuotaCheckin {
  readonly checkedInToday: boolean;
  readonly streakDays: number;
  /** 每次签到的基础点数。 */
  readonly dailyCredit: number;
  /** 今天已经领到的点数。 */
  readonly todayCredit: number;
}

export interface AgentQuotaSnapshot {
  readonly agentId: string;
  readonly provider: string;
  readonly status: AgentQuotaStatus;
  readonly accountType: AgentQuotaAccountType;
  readonly planType?: string | null;
  readonly email?: string | null;
  readonly primary?: QuotaWindow | null;
  readonly secondary?: QuotaWindow | null;
  /** 主、次窗口之外的其他窗口(opencode 的月度窗口和各条预算)。 */
  readonly extra?: ReadonlyArray<QuotaWindow>;
  readonly workspace?: { readonly name: string | null; readonly url: string } | null;
  readonly credits?: QuotaCredits | null;
  readonly ordinaryUsageAllowed?: boolean | null;
  readonly checkin?: QuotaCheckin;
  /** Unix epoch milliseconds when this snapshot was collected. */
  readonly checkedAt: number;
  readonly message?: string;
}

export interface TokenUsageRecord {
  /** Unix epoch milliseconds when the usage occurred. */
  readonly timestamp: number;
  readonly agentId: string;
  readonly provider: string;
  readonly model: string;
  readonly projectId?: string | null;
  readonly threadId?: string | null;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens?: number;
  readonly totalTokens?: number;
  readonly costUsd?: number;
}

export interface TokenUsageTotals {
  readonly turns: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
}

/** Token pricing in USD per 1,000,000 tokens. */
export interface ModelPricing {
  readonly inputPerMillionUsd: number;
  readonly cachedInputPerMillionUsd?: number;
  readonly cacheWritePerMillionUsd?: number;
  readonly outputPerMillionUsd: number;
}

export interface DatedTokenUsage extends TokenUsageTotals {
  /** UTC calendar date in YYYY-MM-DD format. */
  readonly date: string;
}

export interface AgentTokenUsage extends TokenUsageTotals {
  readonly agentId: string;
  readonly provider: string;
}

export interface ModelTokenUsage extends TokenUsageTotals {
  readonly model: string;
}

export interface ProjectTokenUsage extends TokenUsageTotals {
  readonly projectId: string;
}

export interface TokenUsageSummary {
  readonly totals: TokenUsageTotals;
  readonly byDate: ReadonlyArray<DatedTokenUsage>;
  readonly byAgent: ReadonlyArray<AgentTokenUsage>;
  readonly byModel: ReadonlyArray<ModelTokenUsage>;
  readonly byProject: ReadonlyArray<ProjectTokenUsage>;
}

/** 一个回合消耗的 token,各项互不重叠:`input` 不含缓存,`reasoning` 是 `output` 的子集(只用于展示)。 */
export interface UsageTokens {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly reasoning: number;
}

/** 库里的一条用量记录(每个 run 的每个模型一条:一个回合可能用了好几个模型)。 */
export interface UsageRecord extends UsageTokens {
  readonly runId: string;
  readonly threadId: string;
  readonly projectId: string | null;
  readonly agentId: string;
  readonly modelId: string | null;
  readonly thinkingLevel: string | null;
  readonly runKind: "message" | "compact";
  readonly origin: "agent" | null;
  /** agent 自己报的真实费用(美元);没有就是 null。 */
  readonly costUsd: number | null;
  /** Unix epoch milliseconds. */
  readonly recordedAt: number;
}

export interface UsageTotals extends UsageTokens {
  readonly turns: number;
  /** input + cacheRead + cacheWrite + output。 */
  readonly totalTokens: number;
  /** 已知价的部分合计(美元):agent 报的加上估算的。 */
  readonly costUsd: number;
  /** `costUsd` 里按价目表估算的部分。 */
  readonly estimatedCostUsd: number;
  /** 查不到价(或没有模型)的那些回合的 token,不在 `costUsd` 里。 */
  readonly unpricedTokens: number;
}

/** `key` 为 null 的是"未知"(没记到项目或模型)。 */
export interface UsageGroup extends UsageTotals {
  readonly key: string | null;
}

/** 合进同一个模型分组的一项来源:哪个 agent 用的,原来记的名字(带渠道前缀;null = 没记到模型)。 */
export interface UsageModelSource extends UsageTotals {
  readonly agentId: string;
  readonly model: string | null;
}

export interface UsageModelGroup extends UsageGroup {
  readonly sources: ReadonlyArray<UsageModelSource>;
}

export interface UsageDay extends UsageTotals {
  /** 客户端时区的日历日 YYYY-MM-DD。 */
  readonly date: string;
}

export interface UsageSummary {
  readonly totals: UsageTotals;
  readonly byDay: ReadonlyArray<UsageDay>;
  readonly byAgent: ReadonlyArray<UsageGroup>;
  readonly byModel: ReadonlyArray<UsageModelGroup>;
  readonly byProject: ReadonlyArray<UsageGroup>;
}

/** 最细的统计格子:一个时间桶里某 agent × 模型 × 项目的用量。`modelId` / `projectId` 为 "" 是"未知"。 */
export interface UsageSeriesCell extends UsageTokens {
  readonly bucket: string;
  readonly agentId: string;
  readonly modelId: string;
  readonly projectId: string;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly estimatedCostUsd: number;
  readonly unpricedTokens: number;
}

export interface UsageSeries {
  /** 横轴粒度,按范围自动选。 */
  readonly granularity: "hour" | "day" | "month" | "year";
  /** 范围内连续的时间桶(含没有用量的)。 */
  readonly buckets: ReadonlyArray<string>;
  readonly cells: ReadonlyArray<UsageSeriesCell>;
}
