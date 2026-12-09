import type { ModelPricing, TokenUsageRecord } from "./types.ts";

const TOKENS_PER_MILLION = 1_000_000;

/**
 * Starter model pricing table (USD per 1M tokens).
 * Kept extensible; callers may pass a custom resolver to `aggregateTokenUsage`.
 */
export const MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  "gpt-5": {
    inputPerMillionUsd: 1.25,
    cachedInputPerMillionUsd: 0.125,
    outputPerMillionUsd: 10,
  },
  "gpt-5-mini": {
    inputPerMillionUsd: 0.25,
    cachedInputPerMillionUsd: 0.025,
    outputPerMillionUsd: 2,
  },
  "claude-sonnet-4": {
    inputPerMillionUsd: 3,
    cachedInputPerMillionUsd: 0.3,
    cacheWritePerMillionUsd: 3.75,
    outputPerMillionUsd: 15,
  },
  "claude-opus-4": {
    inputPerMillionUsd: 15,
    cachedInputPerMillionUsd: 1.5,
    cacheWritePerMillionUsd: 18.75,
    outputPerMillionUsd: 75,
  },
  "claude-haiku-4": {
    inputPerMillionUsd: 0.8,
    cachedInputPerMillionUsd: 0.08,
    cacheWritePerMillionUsd: 1,
    outputPerMillionUsd: 4,
  },
};

/** Look up pricing for a model ID by exact match or longest prefix match. */
export function findModelPricing(model: string): ModelPricing | null {
  const normalized = model.trim().toLowerCase();
  if (normalized === "") return null;

  const exact = MODEL_PRICING[normalized];
  if (exact !== undefined) return exact;

  let bestKey = "";
  let bestPricing: ModelPricing | null = null;
  for (const [key, pricing] of Object.entries(MODEL_PRICING)) {
    if (
      (normalized.startsWith(`${key}-`) || normalized.startsWith(`${key}@`)) &&
      key.length > bestKey.length
    ) {
      bestKey = key;
      bestPricing = pricing;
    }
  }
  return bestPricing;
}

export function estimateCostUsd(
  usage: Pick<
    TokenUsageRecord,
    "inputTokens" | "cachedInputTokens" | "cacheWriteInputTokens" | "outputTokens"
  >,
  pricing: ModelPricing,
): number {
  const inputCost = (usage.inputTokens / TOKENS_PER_MILLION) * pricing.inputPerMillionUsd;
  const cachedRate = pricing.cachedInputPerMillionUsd ?? pricing.inputPerMillionUsd;
  const cachedCost = (usage.cachedInputTokens / TOKENS_PER_MILLION) * cachedRate;
  const cacheWriteRate = pricing.cacheWritePerMillionUsd ?? pricing.inputPerMillionUsd;
  const cacheWriteCost = (usage.cacheWriteInputTokens / TOKENS_PER_MILLION) * cacheWriteRate;
  const outputCost = (usage.outputTokens / TOKENS_PER_MILLION) * pricing.outputPerMillionUsd;
  return inputCost + cachedCost + cacheWriteCost + outputCost;
}
