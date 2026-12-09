import { estimateCostUsd, findModelPricing } from "./pricing.ts";
import type {
  AgentTokenUsage,
  DatedTokenUsage,
  ModelPricing,
  ModelTokenUsage,
  ProjectTokenUsage,
  TokenUsageRecord,
  TokenUsageSummary,
  TokenUsageTotals,
} from "./types.ts";

interface MutableTotals {
  turns: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export function emptyTokenUsageTotals(): TokenUsageTotals {
  return {
    turns: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
}

function createMutableTotals(): MutableTotals {
  return { ...emptyTokenUsageTotals() };
}

function resolveRecordTotalTokens(record: TokenUsageRecord): number {
  if (record.totalTokens !== undefined) return record.totalTokens;
  return (
    record.inputTokens +
    record.cachedInputTokens +
    record.cacheWriteInputTokens +
    record.outputTokens
  );
}

function resolveRecordCostUsd(
  record: TokenUsageRecord,
  resolvePricing: (model: string) => ModelPricing | null,
): number {
  if (record.costUsd !== undefined) return record.costUsd;
  const pricing = resolvePricing(record.model);
  return pricing === null ? 0 : estimateCostUsd(record, pricing);
}

function addToTotals(
  target: MutableTotals,
  record: TokenUsageRecord,
  totalTokens: number,
  costUsd: number,
): void {
  target.turns += 1;
  target.inputTokens += record.inputTokens;
  target.cachedInputTokens += record.cachedInputTokens;
  target.cacheWriteInputTokens += record.cacheWriteInputTokens;
  target.outputTokens += record.outputTokens;
  target.reasoningOutputTokens += record.reasoningOutputTokens ?? 0;
  target.totalTokens += totalTokens;
  target.costUsd += costUsd;
}

function toUtcDateKey(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

function sortByTotalTokensDesc<T extends TokenUsageTotals>(items: Array<T>): Array<T> {
  return items.sort((a, b) => b.totalTokens - a.totalTokens);
}

export interface AggregateTokenUsageOptions {
  readonly resolvePricing?: ((model: string) => ModelPricing | null) | undefined;
}

export function aggregateTokenUsage(
  records: ReadonlyArray<TokenUsageRecord>,
  options?: AggregateTokenUsageOptions,
): TokenUsageSummary {
  const resolvePricing = options?.resolvePricing ?? findModelPricing;
  const totals = createMutableTotals();
  const dateMap = new Map<string, MutableTotals>();
  const agentMap = new Map<
    string,
    { readonly agentId: string; readonly provider: string; totals: MutableTotals }
  >();
  const modelMap = new Map<string, MutableTotals>();
  const projectMap = new Map<string, MutableTotals>();

  for (const record of records) {
    const totalTokens = resolveRecordTotalTokens(record);
    const costUsd = resolveRecordCostUsd(record, resolvePricing);

    addToTotals(totals, record, totalTokens, costUsd);

    const dateKey = toUtcDateKey(record.timestamp);
    let dateBucket = dateMap.get(dateKey);
    if (dateBucket === undefined) {
      dateBucket = createMutableTotals();
      dateMap.set(dateKey, dateBucket);
    }
    addToTotals(dateBucket, record, totalTokens, costUsd);

    const agentKey = `${record.agentId}\0${record.provider}`;
    let agentBucket = agentMap.get(agentKey);
    if (agentBucket === undefined) {
      agentBucket = {
        agentId: record.agentId,
        provider: record.provider,
        totals: createMutableTotals(),
      };
      agentMap.set(agentKey, agentBucket);
    }
    addToTotals(agentBucket.totals, record, totalTokens, costUsd);

    let modelBucket = modelMap.get(record.model);
    if (modelBucket === undefined) {
      modelBucket = createMutableTotals();
      modelMap.set(record.model, modelBucket);
    }
    addToTotals(modelBucket, record, totalTokens, costUsd);

    if (record.projectId !== undefined && record.projectId !== null && record.projectId !== "") {
      let projectBucket = projectMap.get(record.projectId);
      if (projectBucket === undefined) {
        projectBucket = createMutableTotals();
        projectMap.set(record.projectId, projectBucket);
      }
      addToTotals(projectBucket, record, totalTokens, costUsd);
    }
  }

  const byDate: Array<DatedTokenUsage> = Array.from(dateMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, bucket]) => ({ date, ...bucket }));

  const byAgent: Array<AgentTokenUsage> = sortByTotalTokensDesc(
    Array.from(agentMap.values(), (entry) => ({
      agentId: entry.agentId,
      provider: entry.provider,
      ...entry.totals,
    })),
  );

  const byModel: Array<ModelTokenUsage> = sortByTotalTokensDesc(
    Array.from(modelMap.entries(), ([model, bucket]) => ({ model, ...bucket })),
  );

  const byProject: Array<ProjectTokenUsage> = sortByTotalTokensDesc(
    Array.from(projectMap.entries(), ([projectId, bucket]) => ({ projectId, ...bucket })),
  );

  return {
    totals,
    byDate,
    byAgent,
    byModel,
    byProject,
  };
}
