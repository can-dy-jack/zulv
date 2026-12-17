import type { ModelPricing, TokenUsageRecord, UsageTokens } from "./types.ts";

const TOKENS_PER_MILLION = 1_000_000;

const price = (
  inputPerMillionUsd: number,
  outputPerMillionUsd: number,
  cachedInputPerMillionUsd?: number,
  cacheWritePerMillionUsd?: number,
): ModelPricing => ({
  inputPerMillionUsd,
  outputPerMillionUsd,
  ...(cachedInputPerMillionUsd === undefined ? {} : { cachedInputPerMillionUsd }),
  ...(cacheWritePerMillionUsd === undefined ? {} : { cacheWritePerMillionUsd }),
});

/**
 * Starter model pricing table (USD per 1M tokens).
 * Kept extensible; callers may pass a custom resolver to `aggregateTokenUsage`.
 * OpenAI 系列取自 models.dev 的基础档(长上下文加价档不计,所以是估算)。
 */
export const MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  "gpt-5.1": price(1.25, 10, 0.125),
  "gpt-5.2": price(1.75, 14, 0.175),
  "gpt-5.3-codex": price(1.75, 14, 0.175),
  "gpt-5.4": price(2.5, 15, 0.25),
  "gpt-5.4-mini": price(0.75, 4.5, 0.075),
  "gpt-5.4-nano": price(0.2, 1.25, 0.02),
  "gpt-5.5": price(5, 30, 0.5),
  "gpt-5.6": price(5, 30, 0.5, 6.25),
  "gpt-5.6-sol": price(5, 30, 0.5, 6.25),
  "gpt-5.6-terra": price(2, 12, 0.2, 2.5),
  "gpt-5.6-luna": price(0.2, 1.2, 0.02, 0.25),
  "gpt-6-astra": price(10, 50, 1, 12.5),
  "gpt-6-sol": price(2, 10, 0.2, 2.5),
  "gpt-6-luna": price(0.1, 0.5, 0.01, 0.125),
  "gpt-6.1-sol": price(2, 10, 0.1, 2.5),
  "gpt-6.1-terra": price(1, 5, 0.05, 1.25),
  "gpt-6.2-sol": price(2, 10, 0.1, 2.5),
  "gpt-6.2-astra": price(8, 40, 0.4, 10),
  "gpt-6.3-astra": price(8, 40, 0.4, 10),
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

const EFFORT_SUFFIXES: ReadonlySet<string> = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);

/**
 * 统计里的模型名规整:小写、去掉 `[...]` 后缀、去掉末尾的思考强度(codex 的模型 id 是 `模型/强度`)。
 * 例:`GPT-6.1-sol/xhigh` → `gpt-6.1-sol`;`deepseek/deepseek-v4.1-flash` 原样(前缀是供应商)。
 */
export function normalizeModelId(model: string): string {
  const parts = model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .split("/");
  const last = parts[parts.length - 1] ?? "";
  if (parts.length > 1 && EFFORT_SUFFIXES.has(last)) parts.pop();
  return parts.join("/");
}

/** Look up pricing for a model ID by exact match or longest prefix match. */
export function findModelPricing(model: string): ModelPricing | null {
  const normalized = normalizeModelId(model);
  if (normalized === "") return null;
  // `供应商/模型`:整串没有价就试最后一段
  const tail = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (tail !== normalized) return findModelPricingExact(normalized) ?? findModelPricingExact(tail);
  return findModelPricingExact(normalized);
}

function findModelPricingExact(normalized: string): ModelPricing | null {
  const exact = MODEL_PRICING[normalized];
  if (exact !== undefined) return exact;

  let bestKey = "";
  let bestPricing: ModelPricing | null = null;
  for (const [key, pricing] of Object.entries(MODEL_PRICING)) {
    // 只认日期或 @ 版本后缀(`claude-sonnet-4-20250514`):`gpt-5.5-pro` 这类不能借用 `gpt-5.5` 的价
    if (
      (/^-\d{6,}/.test(normalized.slice(key.length)) || normalized.startsWith(`${key}@`)) &&
      normalized.startsWith(key) &&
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

/**
 * 一条用量记录的金额(美元)。agent 自己报了费用就用它(`reported`);否则按价目表估算(`estimated`);
 * 模型未知或查不到价是 `unpriced`,**不按 0 计**。reasoning 是 output 的子集,不再单独计费。
 */
export type RecordCost =
  | { readonly kind: "reported" | "estimated"; readonly usd: number }
  | { readonly kind: "unpriced" };

export function costOfUsage(
  usage: UsageTokens,
  model: string | null,
  reportedUsd: number | null,
  resolvePricing: (model: string) => ModelPricing | null = findModelPricing,
): RecordCost {
  if (reportedUsd !== null) return { kind: "reported", usd: reportedUsd };
  const pricing = model === null ? null : resolvePricing(model);
  if (pricing === null) return { kind: "unpriced" };
  return {
    kind: "estimated",
    usd: estimateCostUsd(
      {
        inputTokens: usage.input,
        cachedInputTokens: usage.cacheRead,
        cacheWriteInputTokens: usage.cacheWrite,
        outputTokens: usage.output,
      },
      pricing,
    ),
  };
}
