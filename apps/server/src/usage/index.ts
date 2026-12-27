import type {
  CreditRateList,
  PromptWordsParams,
  PromptWordsResult,
  ThreadStats,
  UsageSummaryParams,
  UsageSummaryResult,
  UsagePatternsResult,
} from "@zulv/contracts";
import type { Db } from "../persistence/db.ts";
import type { ModelPricing } from "@zulv/usage";
import { promptWords } from "./promptWords.ts";
import { summarizeStoredUsage, storedUsagePatterns } from "./query.ts";
import { listCreditRates, setCreditRate } from "./creditRates.ts";
import {
  recordSessionCredits,
  recordTurnCredits,
  type CreditSession,
  type TurnCreditsEvent,
} from "./credits.ts";
import { recordTurnUsage, type TurnUsageEvent } from "./recorder.ts";
import { createRunMetrics } from "./runMetrics.ts";
import { threadStatsOf } from "./threadStats.ts";

/**
 * 用量统计模块的入口:`core.ts` 只认这里。采集(`record`,由会话层在 agent 上报 `turn.usage` 时调用)
 * 和查询(`summary`,RPC `getUsageSummary`)都在这个目录里,表在 `schema.ts`;价格由调用方传进来(来自模型库,见 `../models`)。
 */
export function createUsage(db: Db, resolvePricing: (model: string) => ModelPricing | null) {
  return {
    /** 回合用时和自报金额(会话层、编排层旁路喂给它)。 */
    metrics: createRunMetrics(db),
    record: (threadId: string, agentId: string, event: TurnUsageEvent): void =>
      recordTurnUsage(db, threadId, agentId, event),
    /** 回合用掉的点数(`turn.credits`);会话累计口径的要给出是哪个会话,没给就不记。 */
    credits: (
      threadId: string,
      agentId: string,
      provider: string,
      event: TurnCreditsEvent,
      session?: CreditSession,
    ): void => {
      if (event.sessionTotal !== true) recordTurnCredits(db, threadId, agentId, provider, event);
      else if (session !== undefined)
        recordSessionCredits(db, threadId, agentId, provider, session, event);
    },
    /** 按点数计费的 Provider 每点折多少美元。 */
    creditRates: (): CreditRateList => listCreditRates(db),
    setCreditRate: (provider: string, usd: number | null): CreditRateList =>
      setCreditRate(db, provider, usd),
    summary: (params: UsageSummaryParams): UsageSummaryResult =>
      summarizeStoredUsage(db, params, resolvePricing),
    patterns: (params: UsageSummaryParams): UsagePatternsResult =>
      storedUsagePatterns(db, params, resolvePricing),
    /** 提示词词云。 */
    promptWords: (params: PromptWordsParams): PromptWordsResult => promptWords(db, params.days),
    /** 对话详情里的上下文与用量(上下文构成由 `contextInspect.ts` 另给)。 */
    thread: (threadId: string): Omit<ThreadStats, "breakdown"> =>
      threadStatsOf(db, threadId, resolvePricing),
  };
}

export type Usage = ReturnType<typeof createUsage>;
export { ensureUsageSchema } from "./schema.ts";
export { createContextInspector, type ContextInspector } from "./contextInspect.ts";
