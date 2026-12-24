import type { ThreadStats } from "@zulv/contracts";
import { summarizeThread, type ModelPricing, type RunMetricsRecord } from "@zulv/usage";
import { isActiveRunStatus, isCompactRun } from "@zulv/contracts";
import type { Db } from "../persistence/db.ts";
import { listThreadRuns } from "../orchestration/projection.ts";
import { threadCreditsOf } from "./credits.ts";
import { toRecord, type UsageRow } from "./query.ts";

interface MetricsRow {
  run_id: string;
  run_kind: string;
  started_at: number;
  first_output_ms: number | null;
  duration_ms: number;
  model_ms: number;
  tool_ms: number;
  wait_ms: number;
  tool_calls: number;
  reported_cost_usd: number | null;
}

const toMetrics = (row: MetricsRow): RunMetricsRecord => ({
  runId: row.run_id,
  runKind: row.run_kind === "compact" ? "compact" : "message",
  startedAt: row.started_at,
  firstOutputMs: row.first_output_ms,
  durationMs: row.duration_ms,
  modelMs: row.model_ms,
  toolMs: row.tool_ms,
  waitMs: row.wait_ms,
  toolCalls: row.tool_calls,
  reportedCostUsd: row.reported_cost_usd,
});

/**
 * 一个线程的 token、费用和用时(RPC `getThreadStats`,不含上下文构成,那由调用方接上)。
 * 只认线程里现在还在的 run(回退掉的回合不算);回合数从投影里数,含上线前没计时、没记用量的回合。
 */
export function threadStatsOf(
  db: Db,
  threadId: string,
  resolvePricing?: (model: string) => ModelPricing | null,
): Omit<ThreadStats, "breakdown"> {
  const runs = listThreadRuns(db, threadId);
  const alive = new Set(runs.map((run) => run.id));
  const records = (
    db
      .prepare("SELECT * FROM usage_records WHERE thread_id = ?")
      .all(threadId) as unknown as UsageRow[]
  )
    .filter((row) => alive.has(row.run_id))
    .map(toRecord);
  const metrics = (
    db
      .prepare("SELECT * FROM run_metrics WHERE thread_id = ?")
      .all(threadId) as unknown as MetricsRow[]
  )
    .filter((row) => alive.has(row.run_id))
    .map(toMetrics);
  const { tokens, cost, timing } = summarizeThread(records, metrics, resolvePricing);
  const started = runs.filter((run) => run.status !== "queued" && run.status !== "cancelled");
  return {
    tokens,
    cost,
    credits: threadCreditsOf(db, threadId, alive),
    activity: {
      turns: started.filter((run) => !isCompactRun(run) && run.origin !== "agent").length,
      agentTurns: started.filter((run) => !isCompactRun(run) && run.origin === "agent").length,
      compactions: started.filter((run) => isCompactRun(run) && run.status === "completed").length,
      finishedTurns: started.filter((run) => !isActiveRunStatus(run.status)).length,
      ...timing,
    },
  };
}
