import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import type { Db } from "../persistence/db.ts";
import { getRun, getThread } from "../orchestration/projection.ts";

export type TurnUsageEvent = Extract<AdapterEvent, { type: "turn.usage" }>;

/**
 * 记一个回合的用量(每个 run 一条,`run_id` 幂等)。归属(项目、模型、强度、run 类型)在写入时从投影里补全;
 * 查不到 run(被回退或删除了)就只记会话层给的 agent,项目为空。
 * 统计是旁路:任何失败只警告,绝不影响回合收尾。
 */
export function recordTurnUsage(
  db: Db,
  threadId: string,
  agentId: string,
  event: TurnUsageEvent,
  now: () => number = Date.now,
): void {
  try {
    const run = getRun(db, event.runId);
    const thread = getThread(db, threadId);
    const { tokens } = event;
    db.prepare(
      `INSERT OR IGNORE INTO usage_records
        (run_id, thread_id, project_id, agent_id, model_id, thinking_level, run_kind, origin,
         input, cache_read, cache_write, output, reasoning, cost_usd, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.runId,
      threadId,
      thread?.projectId ?? null,
      run?.agentId ?? agentId,
      run?.modelId ?? run?.defaultModelId ?? event.model ?? null,
      run?.thinkingLevel ?? null,
      run?.kind === "compact" ? "compact" : "message",
      run?.origin ?? null,
      tokens.input,
      tokens.cacheRead,
      tokens.cacheWrite,
      tokens.output,
      tokens.reasoning,
      event.costUsd ?? null,
      now(),
    );
  } catch (error) {
    console.warn("usage: failed to record a turn", error instanceof Error ? error.message : error);
  }
}
