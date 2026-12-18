import type { ModelAllowance } from "@zulv/contracts";
import { isAgentNamed, type GroupSubject } from "./modelGroups/rule.ts";

// opencode Go 订阅的所有付费模型共用一份额度(5 小时 / 每周 / 每月),没有"每个模型各一份"。
// 公开的 `GET /inference/go/v1/models`(不要密钥)给每个模型 `go.monthly_usage`:只用这一个模型
// 跑满一个月,套餐能覆盖多少美元(Go 档 $15 ~ $200)。它只是"一美元花在这个模型上占额度的权重",
// 不是这个模型自己的额度;同样花一美元,$15 的模型比 $60 的模型多吃 4 倍额度。
//
// 光看上限不够:模型的 token 单价差几十倍。所以按"一次典型 agent 请求"(约 3.5 万缓存命中的上下文
// + 1 千输出)的价格折成美元,再用 5 小时窗口(月额度的 20%)估算这个窗口大约能发多少次请求。
// 这套口径对着 Console 的"Est. requests / 5 hr"校准过,排序一致、数值在 ±30% 内,所以只当相对
// 参考、分三档,不当承诺。时段加价(`cost.multipliers`)、长上下文和缓存写入不计。
// 取不到就不标(宁可不标,也别标错);这个接口没有稳定性承诺。

const GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models";
const GO_PROVIDER = "opencode-go";
const TIMEOUT_MS = 10_000;
const CACHED_INPUT_TOKENS = 35_000;
const OUTPUT_TOKENS = 1_000;
const ROLLING_SHARE = 0.2;
const HEAVY_BELOW = 300;
const MODERATE_BELOW = 1500;

export type GoAllowances = ReadonlyMap<string, ModelAllowance>;
export type GoAllowanceProbe = () => Promise<GoAllowances | null>;
export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const positive = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

export const allowanceLevel = (requestsPer5h: number): ModelAllowance["level"] =>
  requestsPer5h < HEAVY_BELOW ? "heavy" : requestsPer5h < MODERATE_BELOW ? "moderate" : "light";

/** `/inference/go/v1/models` 的响应 → ACP 清单 id(`opencode-go/<模型 id>`)到消耗档位;形状不对、一个都没有是 null。 */
export function parseGoAllowances(raw: unknown): GoAllowances | null {
  const data = isRecord(raw) ? raw["data"] : undefined;
  if (!Array.isArray(data)) return null;
  const result = new Map<string, ModelAllowance>();
  for (const model of data) {
    if (!isRecord(model) || typeof model["id"] !== "string") continue;
    if (model["type"] !== undefined && model["type"] !== "chat") continue;
    const go = model["go"];
    const usage = isRecord(go) ? go["monthly_usage"] : undefined;
    const limit = isRecord(usage) ? positive(usage["go"]) : null;
    const text = isRecord(model["cost"]) ? model["cost"]["text"] : undefined;
    const input = isRecord(text) ? text["input"] : undefined;
    const inputPrice = isRecord(input) ? positive(input["price"]) : null;
    const outputPrice =
      isRecord(text) && isRecord(text["output"]) ? positive(text["output"]["price"]) : null;
    if (limit === null || inputPrice === null || outputPrice === null) continue;
    const cache = isRecord(input) ? input["cache"] : undefined;
    const cacheRead = (isRecord(cache) ? positive(cache["read"]) : null) ?? inputPrice;
    const cost = (CACHED_INPUT_TOKENS * cacheRead + OUTPUT_TOKENS * outputPrice) / 1_000_000;
    const requestsPer5h = Math.round((ROLLING_SHARE * limit) / cost);
    result.set(`${GO_PROVIDER}/${model["id"]}`, {
      level: allowanceLevel(requestsPer5h),
      requestsPer5h,
    });
  }
  return result.size === 0 ? null : result;
}

export async function fetchGoAllowances(
  doFetch: FetchLike = (url, init) => fetch(url, init),
): Promise<GoAllowances | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const response = await doFetch(GO_MODELS_URL, { signal: abort.signal });
    return response.ok ? parseGoAllowances(await response.json()) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 这个 agent 问各模型消耗档位的办法;没有就是 undefined(清单里不标)。 */
export function goAllowanceProbeOf(agent: GroupSubject): GoAllowanceProbe | undefined {
  return isAgentNamed(agent, "opencode") ? () => fetchGoAllowances() : undefined;
}
