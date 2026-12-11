export type AgentQuotaStatus = "ok" | "unsupported" | "unauthenticated" | "error";

export type AgentQuotaAccountType = "subscription" | "apiKey" | "unknown";

export interface QuotaWindow {
  readonly usedPercent: number;
  readonly windowDurationMins: number | null;
  /** Unix epoch seconds when this window resets, if provided by the backend. */
  readonly resetsAt: number | null;
  readonly label?: string | null;
  /** Credit-based quotas (e.g. Kiro): amount used and total allowance in this window. */
  readonly used?: number | null;
  readonly limit?: number | null;
}

export interface QuotaCredits {
  readonly hasCredits: boolean;
  readonly unlimited: boolean;
  readonly balance: string | null;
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
  readonly credits?: QuotaCredits | null;
  readonly ordinaryUsageAllowed?: boolean | null;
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
