import type { UsageSummaryParams, UsageSummaryResult, UsagePatternsResult } from "@zulv/contracts";
import type { Db } from "../persistence/db.ts";
import type { ModelPricing } from "@zulv/usage";
import { summarizeStoredUsage, storedUsagePatterns } from "./query.ts";
import { recordTurnUsage, type TurnUsageEvent } from "./recorder.ts";

/**
 * 用量统计模块的入口:`core.ts` 只认这里。采集(`record`,由会话层在 agent 上报 `turn.usage` 时调用)
 * 和查询(`summary`,RPC `getUsageSummary`)都在这个目录里,表在 `schema.ts`;价格由调用方传进来(来自模型库,见 `../models`)。
 */
export function createUsage(db: Db, resolvePricing: (model: string) => ModelPricing | null) {
  return {
    record: (threadId: string, agentId: string, event: TurnUsageEvent): void =>
      recordTurnUsage(db, threadId, agentId, event),
    summary: (params: UsageSummaryParams): UsageSummaryResult =>
      summarizeStoredUsage(db, params, resolvePricing),
    patterns: (params: UsageSummaryParams): UsagePatternsResult =>
      storedUsagePatterns(db, params, resolvePricing),
  };
}

export type Usage = ReturnType<typeof createUsage>;
export { ensureUsageSchema } from "./schema.ts";
