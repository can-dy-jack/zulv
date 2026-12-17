import type { UsageSummaryParams, UsageSummaryResult } from "@zulv/contracts";
import type { Db } from "../persistence/db.ts";
import { summarizeStoredUsage } from "./query.ts";
import { recordTurnUsage, type TurnUsageEvent } from "./recorder.ts";

/**
 * 用量统计模块的入口:`core.ts` 只认这里。采集(`record`,由会话层在 agent 上报 `turn.usage` 时调用)
 * 和查询(`summary`,RPC `getUsageSummary`)都在这个目录里,表在 `schema.ts`。
 */
export function createUsage(db: Db) {
  return {
    record: (threadId: string, agentId: string, event: TurnUsageEvent): void =>
      recordTurnUsage(db, threadId, agentId, event),
    summary: (params: UsageSummaryParams): UsageSummaryResult => summarizeStoredUsage(db, params),
  };
}

export type Usage = ReturnType<typeof createUsage>;
export { ensureUsageSchema } from "./schema.ts";
