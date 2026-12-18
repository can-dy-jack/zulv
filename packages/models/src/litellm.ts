import type { FallbackPrice } from "./types.ts";

// LiteLLM 的 `model_prices_and_context_window.json` → 兜底价格。只在 models.dev 查不到第一方价格时用:
// 它条目多(各云平台、各地区各列一遍),所以只认厂商自己的 provider,其余转售平台的价格不要。

/** 厂商自己的 provider,越靠前越优先(同一个名字有几条时取靠前的)。 */
const FIRST_PARTY = [
  "openai",
  "anthropic",
  "gemini",
  "xai",
  "deepseek",
  "mistral",
  "zai",
  "dashscope",
  "minimax",
  "moonshot",
  "cohere",
  "cohere_chat",
  "volcengine",
  "tencent",
] as const;

const MODES: ReadonlySet<string> = new Set(["chat", "responses", "completion"]);
const PER_MILLION = 1_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const perMillion = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value * PER_MILLION
    : undefined;

/** 去掉 `provider/` 前缀、`[..]` 和 `:tag`,小写:和模型库的 key 一个写法。 */
const keyOf = (name: string): string =>
  (name.split("/").pop() ?? name)
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, "")
    .replace(/:[^:]*$/, "")
    .trim();

/** 数字乘一百万会带出 `2.8000000000000003` 这样的浮点尾巴。 */
const clean = (value: number): number => Number(value.toPrecision(10));

export function fallbackPricesFromLitellm(raw: unknown): FallbackPrice[] {
  if (!isRecord(raw)) return [];
  const best = new Map<string, { rank: number; price: FallbackPrice }>();
  for (const [name, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) continue;
    const provider = entry["litellm_provider"];
    const rank = FIRST_PARTY.findIndex((id) => id === provider);
    if (rank === -1 || !MODES.has(String(entry["mode"]))) continue;
    const input = perMillion(entry["input_cost_per_token"]);
    const output = perMillion(entry["output_cost_per_token"]);
    const model = keyOf(name);
    if (input === undefined || output === undefined || model === "") continue;
    const cacheRead = perMillion(entry["cache_read_input_token_cost"]);
    const cacheWrite = perMillion(entry["cache_creation_input_token_cost"]);
    const found = best.get(model);
    if (found !== undefined && found.rank <= rank) continue;
    best.set(model, {
      rank,
      price: {
        model,
        input: clean(input),
        output: clean(output),
        ...(cacheRead === undefined ? {} : { cacheRead: clean(cacheRead) }),
        ...(cacheWrite === undefined ? {} : { cacheWrite: clean(cacheWrite) }),
      },
    });
  }
  return [...best.values()]
    .map(({ price }) => price)
    .sort((a, b) => a.model.localeCompare(b.model));
}
