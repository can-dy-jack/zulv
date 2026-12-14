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
  | "factoryMonthly";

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
  readonly label?: string | null;
  /** Credit-based quotas (e.g. Kiro): amount used and total allowance in this window. */
  readonly used?: number | null;
  readonly limit?: number | null;
  readonly id?: QuotaWindowId;
  /** `used` / `limit` 的单位:usd 是美元;不写是点数。 */
  readonly unit?: "usd";
  readonly limited?: boolean;
  readonly budget?: QuotaBudgetInfo;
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
