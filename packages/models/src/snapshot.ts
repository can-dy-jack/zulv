import { fallbackPricesFromLitellm } from "./litellm.ts";
import { modelDataFromModelsDev } from "./modelsDev.ts";
import type { FallbackPrice, ModelData, ModelRow } from "./types.ts";

/** 数据源的地址。 */
export const MODELS_DEV_URL = "https://models.dev/api.json";
export const LITELLM_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

/** 快照的结构版本:读到别的版本当作没有。 */
export const SNAPSHOT_VERSION = 1;

/**
 * 模型库的一份快照:从 models.dev(能力和价格)和 LiteLLM(兜底价格)整理出来的数据。
 * 随客户端带一份(开发者用脚本刷新),运行时联网拉到新的就存进本地缓存、换上。
 */
export interface ModelSnapshot {
  readonly version: typeof SNAPSHOT_VERSION;
  /** 数据拉取的时间(ISO)。 */
  readonly fetchedAt: string;
  readonly data: ModelData;
  readonly fallbackPrices: ReadonlyArray<FallbackPrice>;
}

export function buildSnapshot(
  modelsDev: unknown,
  litellm: unknown,
  fetchedAt: Date = new Date(),
): ModelSnapshot {
  return {
    version: SNAPSHOT_VERSION,
    fetchedAt: fetchedAt.toISOString(),
    data: modelDataFromModelsDev(modelsDev),
    fallbackPrices: fallbackPricesFromLitellm(litellm),
  };
}

/**
 * 上游会把下线的老模型删掉(`claude-opus-4-1` 这类),但历史用量还要按它们的价格算金额:
 * 新快照里没有、上一份有的(有价格的)模型和兜底价格带过来,模型标成已下线;
 * 模型还在、但新快照里它没有价格了(上游只剩转售平台的条目),上一份的价格当兜底价格留着。
 */
export function keepRetired(previous: ModelSnapshot | null, next: ModelSnapshot): ModelSnapshot {
  if (previous === null) return next;
  const models = new Set(next.data.models.map((row) => row.model));
  const aliases = new Set(next.data.aliases.map((entry) => entry.alias));
  const pricedNow = new Set(
    next.data.models.flatMap((row) => (row.price === undefined ? [] : [row.model])),
  );
  const priced = new Set(next.fallbackPrices.map((entry) => entry.model));
  const lostPrice = previous.data.models.flatMap((row) =>
    row.price === undefined || pricedNow.has(row.model) || !models.has(row.model)
      ? []
      : [{ model: row.model, ...row.price }],
  );
  const kept = previous.data.models.filter(
    (row) => row.price !== undefined && !models.has(row.model),
  );
  const keptNames = new Set([...models, ...kept.map((row) => row.model)]);
  return {
    ...next,
    data: {
      models: [
        ...next.data.models,
        ...kept.map((row): ModelRow => ({ ...row, status: "retired" })),
      ],
      aliases: [
        ...next.data.aliases,
        ...previous.data.aliases.filter(
          (entry) => !aliases.has(entry.alias) && keptNames.has(entry.model),
        ),
      ],
    },
    fallbackPrices: [
      ...next.fallbackPrices,
      ...[...previous.fallbackPrices, ...lostPrice].filter((entry, at, all) => {
        if (priced.has(entry.model)) return false;
        // 同一个模型两边都有时,模型库自己的价格(lostPrice,排在后面)比旧的兜底价格准
        return all.findLastIndex((other) => other.model === entry.model) === at;
      }),
    ],
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 读快照;结构不对(或版本不对)是 null,不抛错。里面的行只做形状检查,字段写坏的行丢掉。 */
export function parseSnapshot(text: string): ModelSnapshot | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw["version"] !== SNAPSHOT_VERSION) return null;
  const data = raw["data"];
  const fetchedAt = raw["fetchedAt"];
  const prices = raw["fallbackPrices"];
  if (
    typeof fetchedAt !== "string" ||
    !Number.isFinite(Date.parse(fetchedAt)) ||
    !isRecord(data) ||
    !Array.isArray(data["models"]) ||
    !Array.isArray(data["aliases"]) ||
    !Array.isArray(prices)
  )
    return null;
  const models = data["models"].filter(
    (row): row is ModelData["models"][number] =>
      isRecord(row) &&
      typeof row["model"] === "string" &&
      typeof row["name"] === "string" &&
      typeof row["vendor"] === "string" &&
      typeof row["kind"] === "string",
  );
  const aliases = data["aliases"].filter(
    (row): row is ModelData["aliases"][number] =>
      isRecord(row) && typeof row["alias"] === "string" && typeof row["model"] === "string",
  );
  const fallbackPrices = prices.filter(
    (row): row is FallbackPrice =>
      isRecord(row) &&
      typeof row["model"] === "string" &&
      typeof row["input"] === "number" &&
      typeof row["output"] === "number",
  );
  return { version: SNAPSHOT_VERSION, fetchedAt, data: { models, aliases }, fallbackPrices };
}
