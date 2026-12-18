import type { ModelPricing, TokenUsageRecord, UsageTokens } from "./types.ts";

const TOKENS_PER_MILLION = 1_000_000;

/** 没给价格来源时:什么都查不到(按"未定价"算,不猜)。 */
export const noPricing = (): null => null;

/** 规整后的模型名 → 价格。 */
export type PriceTable = Readonly<Record<string, ModelPricing>>;

/** 价格行 → 价格表(价格来自模型库,见 `packages/models`;这个包只管怎么用价格,自己不带价格)。 */
export function priceTableOf(
  entries: ReadonlyArray<{
    readonly model: string;
    readonly input: number;
    readonly output: number;
    readonly cacheRead?: number | null | undefined;
    readonly cacheWrite?: number | null | undefined;
  }>,
): PriceTable {
  const table: Record<string, ModelPricing> = {};
  for (const entry of entries)
    table[entry.model] = {
      inputPerMillionUsd: entry.input,
      outputPerMillionUsd: entry.output,
      ...(entry.cacheRead == null ? {} : { cachedInputPerMillionUsd: entry.cacheRead }),
      ...(entry.cacheWrite == null ? {} : { cacheWritePerMillionUsd: entry.cacheWrite }),
    };
  return table;
}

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

/**
 * 拿一张价格表造查价函数:模型名先规整,再按名字精确匹配,没有再认"表里的名字 + 日期或 @ 版本后缀"
 * (`claude-sonnet-4-20250514`;`gpt-5.5-pro` 这类不能借用 `gpt-5.5` 的价),`供应商/模型` 整串没有就试最后一段。
 * 查不到是 null,不猜。
 */
export function createPricingResolver(table: PriceTable): (model: string) => ModelPricing | null {
  const keys = Object.keys(table);
  const exact = (normalized: string): ModelPricing | null => {
    const hit = table[normalized];
    if (hit !== undefined) return hit;
    let bestKey = "";
    let bestPricing: ModelPricing | null = null;
    for (const key of keys) {
      if (
        (/^-\d{6,}/.test(normalized.slice(key.length)) || normalized.startsWith(`${key}@`)) &&
        normalized.startsWith(key) &&
        key.length > bestKey.length
      ) {
        bestKey = key;
        bestPricing = table[key] ?? null;
      }
    }
    return bestPricing;
  };
  return (model) => {
    const normalized = normalizeModelId(model);
    if (normalized === "") return null;
    const tail = normalized.slice(normalized.lastIndexOf("/") + 1);
    return tail === normalized ? exact(normalized) : (exact(normalized) ?? exact(tail));
  };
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
  resolvePricing: (model: string) => ModelPricing | null = noPricing,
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
