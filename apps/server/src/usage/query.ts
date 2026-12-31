import type { UsageSummaryParams, UsageSummaryResult, UsagePatternsResult } from "@zulv/contracts";
import {
  chooseGranularity,
  summarizePatterns,
  summarizeUsage,
  summarizeUsageCells,
  usageBuckets,
  usageModelKey,
  usageModelName,
  type ModelPricing,
  type UsageRecord,
} from "@zulv/usage";
import type { Db } from "../persistence/db.ts";
import { getProjectRecord } from "../workspace/projects.ts";
import { creditPricingResolver, creditTotalsOf, readCreditUsage } from "./credits.ts";
import { SHOWN_CREDITS } from "./creditRates.ts";

export interface UsageRow {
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

export const toRecord = (row: UsageRow): UsageRecord => ({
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
function readUsage(db: Db, params: UsageSummaryParams) {
  if (params.source === "credits") {
    const credit = readCreditUsage(db, params);
    return {
      records: credit.records,
      filters: {
        agents: credit.agents.sort(),
        models: credit.models,
        projects: projectFilters(db, credit.projectIds),
      },
      coverage: credit.coverage,
    };
  }
  const agents = only(params.agentIds);
  const projects = only(params.projectIds);
  const models = only(params.modelIds);
  const rows = db
    .prepare("SELECT * FROM usage_records WHERE recorded_at >= ? AND recorded_at <= ?")
    .all(params.from, params.to) as unknown as UsageRow[];
  const records = rows
    .map(toRecord)
    .filter(
      (record) =>
        (agents === null || agents.has(record.agentId)) &&
        (projects === null || projects.has(record.projectId ?? "")) &&
        (models === null || models.has(usageModelName(record) ?? "")),
    );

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
    ).map((row) => usageModelName({ modelId: row.model_id }) ?? ""),
  );
  const span = db
    .prepare("SELECT MIN(recorded_at) AS first, MAX(recorded_at) AS last FROM usage_records")
    .get() as unknown as { first: number | null; last: number | null };

  return {
    records,
    filters: {
      agents: agentIds.sort(),
      models: [...modelKeys].sort(),
      projects: projectFilters(db, projectIds),
    },
    coverage: { first: span.first, last: span.last },
  };
}

const projectFilters = (db: Db, projectIds: ReadonlyArray<string | null>) =>
  projectIds.map((id) => {
    const record = id === null ? null : getProjectRecord(db, id);
    return {
      id: id ?? "",
      name: record?.project.name ?? null,
      removed: id !== null && (record === null || record.removed),
    };
  });

/**
 * 范围内跑完过回合(或记到过点数)、但一条 token 记录都没有的 agent。回合取自 `run_metrics`(不随对话删除);
 * 压缩回合和没跑完的不算,它们本来就可能没有用量。
 */
function uncountedAgents(db: Db, { from, to }: UsageSummaryParams) {
  const agentsIn = (table: string, where = "") =>
    new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT agent_id FROM ${table} WHERE recorded_at >= ? AND recorded_at <= ?${where}`,
          )
          .all(from, to) as unknown as Array<{ agent_id: string }>
      ).map((row) => row.agent_id),
    );
  const ran = agentsIn("run_metrics", " AND status = 'completed' AND run_kind = 'message'");
  const counted = agentsIn("usage_records");
  const credits = agentsIn("run_credits", ` AND ${SHOWN_CREDITS}`);
  return [...new Set([...ran, ...credits])]
    .filter((agentId) => !counted.has(agentId))
    .sort()
    .map((agentId) => ({ agentId, credits: credits.has(agentId) }));
}

/** 点数那一类的金额按每点价格算,不用模型价目表。 */
const pricingFor = (
  db: Db,
  params: UsageSummaryParams,
  resolvePricing?: (model: string) => ModelPricing | null,
) => (params.source === "credits" ? creditPricingResolver(db) : resolvePricing);

/** 点数的模型是 `<provider>/<模型>`,前缀是计费方,不能去掉。 */
const modelKeyFor = (params: UsageSummaryParams) =>
  params.source === "credits" ? usageModelKey : usageModelName;

export function summarizeStoredUsage(
  db: Db,
  params: UsageSummaryParams,
  resolvePricing?: (model: string) => ModelPricing | null,
): UsageSummaryResult {
  const { records, filters, coverage } = readUsage(db, params);
  resolvePricing = pricingFor(db, params, resolvePricing);
  const { tzOffsetMinutes, to } = params;
  const modelKeyOf = modelKeyFor(params);
  const { byDay: _byDay, ...summary } = summarizeUsage(records, {
    tzOffsetMinutes,
    resolvePricing,
    modelKeyOf,
  });
  const from =
    coverage.first === null ? params.from : Math.min(Math.max(params.from, coverage.first), to);
  const granularity = chooseGranularity(from, to, tzOffsetMinutes);
  return {
    ...summary,
    filters,
    coverage,
    series: {
      granularity,
      buckets: usageBuckets(from, to, tzOffsetMinutes, granularity),
      cells: summarizeUsageCells(records, {
        tzOffsetMinutes,
        granularity,
        resolvePricing,
        modelKeyOf,
      }),
    },
    ...(params.source === "credits"
      ? {}
      : { credits: creditTotalsOf(db, params), uncounted: uncountedAgents(db, params) }),
  };
}

export function storedUsagePatterns(
  db: Db,
  params: UsageSummaryParams,
  resolvePricing?: (model: string) => ModelPricing | null,
): UsagePatternsResult {
  const { records, filters, coverage } = readUsage(db, params);
  resolvePricing = pricingFor(db, params, resolvePricing);
  // 仅“全部”从第一条记录算起。固定范围保留最早一条前面的空日子。
  const from = params.from === 0 ? (coverage.first ?? params.to) : params.from;
  return {
    ...summarizePatterns(records, {
      from,
      to: params.to,
      tzOffsetMinutes: params.tzOffsetMinutes,
      resolvePricing,
      modelKeyOf: modelKeyFor(params),
    }),
    filters,
    coverage,
    ...(params.source === "credits" ? {} : { uncounted: uncountedAgents(db, params) }),
  };
}
