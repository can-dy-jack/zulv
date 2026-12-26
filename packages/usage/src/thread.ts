import { costOfUsage } from "./pricing.ts";
import { usageModelName } from "./summarize.ts";
import type { ModelPricing, UsageRecord } from "./types.ts";

/** 一个回合的用时(`run_metrics` 的一行)。 */
export interface RunMetricsRecord {
  readonly runId: string;
  readonly runKind: "message" | "compact";
  readonly startedAt: number;
  /** 发出到第一个输出;没有任何输出是 null。 */
  readonly firstOutputMs: number | null;
  readonly durationMs: number;
  readonly modelMs: number;
  readonly toolMs: number;
  readonly waitMs: number;
  readonly toolCalls: number;
  /** agent 自报的金额(会话累计在这个回合的增量,美元);没有是 null。 */
  readonly reportedCostUsd: number | null;
}

export interface ThreadTokenSummary {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly reasoning: number;
  readonly total: number;
  readonly cacheHitRate: number | null;
  readonly turnsCounted: number;
  /** 按 token 从多到少;模型未知是 null。 */
  readonly byModel: ReadonlyArray<{ readonly model: string | null; readonly total: number }>;
}

export interface ThreadCostSummary {
  readonly totalUsd: number;
  readonly reportedUsd: number;
  readonly estimatedUsd: number;
  readonly unpricedTokens: number;
  readonly source: "reported" | "estimated" | "mixed" | null;
}

export interface ThreadTimingSummary {
  readonly toolCalls: number;
  readonly durationMs: number;
  readonly modelMs: number;
  readonly toolMs: number;
  readonly waitMs: number;
  readonly avgFirstOutputMs: number | null;
  readonly outputTps: number | null;
  readonly measuredTurns: number;
  readonly measuredSince: number | null;
}

export interface ThreadSummary {
  readonly tokens: ThreadTokenSummary;
  readonly cost: ThreadCostSummary;
  readonly timing: ThreadTimingSummary;
}

/**
 * 一个线程的 token、费用和用时(对话详情里的"上下文与用量")。
 * - token:`usage_records` 逐行相加;
 * - 费用逐回合算:agent 自报了(`run_metrics.reportedCostUsd`)就用它,否则按价目表估这个回合的各模型用量,
 *   查不到价的 token 记进 `unpricedTokens`(不当 0);
 * - 用时:只算有计时的回合;首个输出不算压缩回合;输出速度 ≈ 输出 token / 模型用时,只算同时有用量和计时的非压缩回合。
 */
export function summarizeThread(
  records: ReadonlyArray<UsageRecord>,
  metrics: ReadonlyArray<RunMetricsRecord>,
  resolvePricing?: (model: string) => ModelPricing | null,
): ThreadSummary {
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 };
  const models = new Map<string | null, number>();
  const recordsByRun = new Map<string, UsageRecord[]>();
  for (const record of records) {
    tokens.input += record.input;
    tokens.cacheRead += record.cacheRead;
    tokens.cacheWrite += record.cacheWrite;
    tokens.output += record.output;
    tokens.reasoning += record.reasoning;
    const total = record.input + record.cacheRead + record.cacheWrite + record.output;
    const key = usageModelName(record);
    models.set(key, (models.get(key) ?? 0) + total);
    const list = recordsByRun.get(record.runId);
    if (list === undefined) recordsByRun.set(record.runId, [record]);
    else list.push(record);
  }
  const inputTotal = tokens.input + tokens.cacheRead + tokens.cacheWrite;

  const metricsByRun = new Map(metrics.map((metric) => [metric.runId, metric]));
  let reportedUsd = 0;
  let estimatedUsd = 0;
  let unpricedTokens = 0;
  let reportedTurns = 0;
  let estimatedTurns = 0;
  for (const metric of metrics)
    if (metric.reportedCostUsd !== null) {
      reportedUsd += metric.reportedCostUsd;
      reportedTurns += 1;
    }
  for (const [runId, list] of recordsByRun) {
    if ((metricsByRun.get(runId)?.reportedCostUsd ?? null) !== null) continue;
    let priced = false;
    for (const record of list) {
      const cost = costOfUsage(record, record.modelId, record.costUsd, resolvePricing);
      if (cost.kind === "unpriced")
        unpricedTokens += record.input + record.cacheRead + record.cacheWrite + record.output;
      else {
        estimatedUsd += cost.usd;
        priced = true;
      }
    }
    if (priced) estimatedTurns += 1;
  }

  let firstOutputSum = 0;
  let firstOutputCount = 0;
  let tpsOutput = 0;
  let tpsMs = 0;
  const timing = { toolCalls: 0, durationMs: 0, modelMs: 0, toolMs: 0, waitMs: 0 };
  let measuredSince: number | null = null;
  for (const metric of metrics) {
    timing.toolCalls += metric.toolCalls;
    timing.durationMs += metric.durationMs;
    timing.modelMs += metric.modelMs;
    timing.toolMs += metric.toolMs;
    timing.waitMs += metric.waitMs;
    measuredSince =
      measuredSince === null ? metric.startedAt : Math.min(measuredSince, metric.startedAt);
    if (metric.runKind === "compact") continue;
    if (metric.firstOutputMs !== null) {
      firstOutputSum += metric.firstOutputMs;
      firstOutputCount += 1;
    }
    const list = recordsByRun.get(metric.runId);
    if (list !== undefined && metric.modelMs > 0) {
      tpsOutput += list.reduce((sum, record) => sum + record.output, 0);
      tpsMs += metric.modelMs;
    }
  }

  return {
    tokens: {
      ...tokens,
      total: inputTotal + tokens.output,
      cacheHitRate: inputTotal === 0 ? null : tokens.cacheRead / inputTotal,
      turnsCounted: recordsByRun.size,
      byModel: [...models]
        .map(([model, total]) => ({ model, total }))
        .sort((a, b) => b.total - a.total),
    },
    cost: {
      totalUsd: reportedUsd + estimatedUsd,
      reportedUsd,
      estimatedUsd,
      unpricedTokens,
      source:
        reportedTurns > 0 && estimatedTurns > 0
          ? "mixed"
          : reportedTurns > 0
            ? "reported"
            : estimatedTurns > 0
              ? "estimated"
              : null,
    },
    timing: {
      ...timing,
      avgFirstOutputMs: firstOutputCount === 0 ? null : firstOutputSum / firstOutputCount,
      outputTps: tpsMs === 0 || tpsOutput === 0 ? null : tpsOutput / (tpsMs / 1000),
      measuredTurns: metrics.length,
      measuredSince,
    },
  };
}
