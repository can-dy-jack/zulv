import type { UsageSummaryParams, UsageSummaryResult } from "@zulv/contracts";
import {
  chooseGranularity,
  summarizeUsage,
  summarizeUsageCells,
  usageBuckets,
  usageModelKey,
  type ModelPricing,
  type UsageRecord,
} from "@zulv/usage";
import type { Db } from "../persistence/db.ts";
import { getProjectRecord } from "../workspace/projects.ts";

interface Row {
  run_id: string;
  thread_id: string;
  project_id: string | null;
  agent_id: string;
  model_id: string;
  thinking_level: string | null;
  run_kind: string;
  origin: string | null;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  reasoning: number;
  cost_usd: number | null;
  recorded_at: number;
}

const toRecord = (row: Row): UsageRecord => ({
  runId: row.run_id,
  threadId: row.thread_id,
  projectId: row.project_id,
  agentId: row.agent_id,
  modelId: row.model_id === "" ? null : row.model_id,
  thinkingLevel: row.thinking_level,
  runKind: row.run_kind === "compact" ? "compact" : "message",
  origin: row.origin === "agent" ? "agent" : null,
  costUsd: row.cost_usd,
  recordedAt: row.recorded_at,
  input: row.input,
  cacheRead: row.cache_read,
  cacheWrite: row.cache_write,
  output: row.output,
  reasoning: row.reasoning,
});

const only = (list: ReadonlyArray<string> | undefined): Set<string> | null =>
  list === undefined ? null : new Set(list);

/**
 * 用量与支出汇总。v1 数据量小:按时间范围读出行,在内存里按筛选过滤、汇总。
 * 筛选里项目和模型的 "" 表示"未知"。
 */
export function summarizeStoredUsage(
  db: Db,
  params: UsageSummaryParams,
  resolvePricing?: (model: string) => ModelPricing | null,
): UsageSummaryResult {
  const agents = only(params.agentIds);
  const projects = only(params.projectIds);
  const models = only(params.modelIds);
  const rows = db
    .prepare("SELECT * FROM usage_records WHERE recorded_at >= ? AND recorded_at <= ?")
    .all(params.from, params.to) as unknown as Row[];
  const records = rows
    .map(toRecord)
    .filter(
      (record) =>
        (agents === null || agents.has(record.agentId)) &&
        (projects === null || projects.has(record.projectId ?? "")) &&
        (models === null || models.has(usageModelKey(record) ?? "")),
    );
  const { byDay: _byDay, ...summary } = summarizeUsage(records, {
    tzOffsetMinutes: params.tzOffsetMinutes,
    resolvePricing,
  });

  const column = (name: string) =>
    (
      db.prepare(`SELECT DISTINCT ${name} AS value FROM usage_records`).all() as unknown as Array<{
        value: string | null;
      }>
    ).map((row) => row.value);
  const agentIds = column("agent_id").filter((id): id is string => id !== null);
  const projectIds = column("project_id");
  const modelKeys = new Set(
    (
      db.prepare("SELECT DISTINCT model_id FROM usage_records").all() as unknown as Array<{
        model_id: string | null;
      }>
    ).map((row) => usageModelKey({ modelId: row.model_id }) ?? ""),
  );
  const span = db
    .prepare("SELECT MIN(recorded_at) AS first, MAX(recorded_at) AS last FROM usage_records")
    .get() as unknown as { first: number | null; last: number | null };

  // "全部"从第一条记录算起,横轴不会被很早的起点撑长
  const from =
    span.first === null ? params.from : Math.min(Math.max(params.from, span.first), params.to);
  const granularity = chooseGranularity(from, params.to, params.tzOffsetMinutes);
  const series = {
    granularity,
    buckets: usageBuckets(from, params.to, params.tzOffsetMinutes, granularity),
    cells: summarizeUsageCells(records, {
      tzOffsetMinutes: params.tzOffsetMinutes,
      granularity,
      resolvePricing,
    }),
  };

  return {
    ...summary,
    series,
    filters: {
      agents: agentIds.sort(),
      models: [...modelKeys].sort(),
      projects: projectIds.map((id) => {
        const record = id === null ? null : getProjectRecord(db, id);
        return {
          id: id ?? "",
          name: record?.project.name ?? null,
          removed: id !== null && (record === null || record.removed),
        };
      }),
    },
    coverage: { first: span.first, last: span.last },
  };
}
