import { MODALITIES } from "./schema.ts";
import type { Modality, ModelData, ModelKind, ModelRow } from "./types.ts";

// models.dev 的数据 → 模型库(`ModelData`)。纯逻辑,联网和缓存在服务端的 `apps/server/src/models`。
//
// models.dev 一个模型会被几十个转售平台各列一遍(价格还差很多),所以先按 `canonical_model_id`
// (`厂商/模型`)把它们合成一组,一组一行:厂商取前缀,没有 canonical 的第一方条目按"平台/id"补一个,
// 才能和转售平台的同一个模型合到一起。能力优先取第一方的;价格只取第一方的(转售价各家不一样,拿来算金额会误导)。

export interface DevEntry {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly canonical: string;
  /** models.dev 没给 `canonical_model_id`,`canonical` 是按"平台/id"补的。 */
  readonly synthetic: boolean;
  readonly family?: string;
  readonly cost?: {
    readonly input?: number;
    readonly output?: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  };
  readonly context?: number;
  readonly maxOutput?: number;
  readonly input?: ReadonlyArray<Modality>;
  readonly output?: ReadonlyArray<Modality>;
  readonly reasoning?: boolean;
  readonly efforts?: ReadonlyArray<string>;
  readonly releaseDate?: string;
  readonly knowledge?: string;
  readonly deprecated: boolean;
}

export interface DevGroup {
  readonly canonical: string;
  readonly vendor: string;
  /** 模型库里的 `model`:规整后的小写名字。 */
  readonly key: string;
  readonly entries: ReadonlyArray<DevEntry>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;
const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
const nonNegative = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const modalitiesOf = (value: unknown): Modality[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = [
    ...new Set(
      value.filter((item): item is Modality =>
        (MODALITIES as ReadonlyArray<unknown>).includes(item),
      ),
    ),
  ];
  return list.length === 0 ? undefined : list;
};

/** models.dev 的 api.json → 平铺的条目(每个平台的每个模型一条)。格式不认识的丢掉。 */
export function flatten(raw: unknown): DevEntry[] {
  if (!isRecord(raw)) return [];
  const entries: DevEntry[] = [];
  for (const [provider, platform] of Object.entries(raw)) {
    const models = isRecord(platform) ? platform["models"] : undefined;
    if (!isRecord(models)) continue;
    for (const [key, model] of Object.entries(models)) {
      if (!isRecord(model)) continue;
      const id = text(model["id"]) ?? key;
      const cost = isRecord(model["cost"]) ? model["cost"] : {};
      const limit = isRecord(model["limit"]) ? model["limit"] : {};
      const mods = isRecord(model["modalities"]) ? model["modalities"] : {};
      const efforts = (
        Array.isArray(model["reasoning_options"]) ? model["reasoning_options"] : []
      ).flatMap((option): string[] =>
        isRecord(option) && option["type"] === "effort" && Array.isArray(option["values"])
          ? option["values"].filter((value): value is string => typeof value === "string")
          : [],
      );
      const input = nonNegative(cost["input"]);
      const output = nonNegative(cost["output"]);
      const cacheRead = nonNegative(cost["cache_read"]);
      const cacheWrite = nonNegative(cost["cache_write"]);
      const context = positive(limit["context"]);
      const maxOutput = positive(limit["output"]);
      const inputModalities = modalitiesOf(mods["input"]);
      const outputModalities = modalitiesOf(mods["output"]);
      const family = text(model["family"]);
      const releaseDate = text(model["release_date"]);
      const knowledge = text(model["knowledge"]);
      entries.push({
        provider,
        id,
        name: text(model["name"]) ?? id,
        canonical: text(model["canonical_model_id"]) ?? `${provider}/${id}`,
        synthetic: text(model["canonical_model_id"]) === undefined,
        deprecated: model["status"] === "deprecated",
        ...(family === undefined ? {} : { family }),
        ...(input === undefined && output === undefined
          ? {}
          : {
              cost: {
                ...(input === undefined ? {} : { input }),
                ...(output === undefined ? {} : { output }),
                ...(cacheRead === undefined ? {} : { cacheRead }),
                ...(cacheWrite === undefined ? {} : { cacheWrite }),
              },
            }),
        ...(context === undefined ? {} : { context }),
        ...(maxOutput === undefined ? {} : { maxOutput }),
        ...(inputModalities === undefined ? {} : { input: inputModalities }),
        ...(outputModalities === undefined ? {} : { output: outputModalities }),
        ...(typeof model["reasoning"] === "boolean" ? { reasoning: model["reasoning"] } : {}),
        ...(efforts.length === 0 ? {} : { efforts: [...new Set(efforts)] }),
        ...(releaseDate === undefined ? {} : { releaseDate }),
        ...(knowledge === undefined ? {} : { knowledge }),
      });
    }
  }
  return entries;
}

/** `厂商/模型` 里的模型部分 → 模型库的 key:小写,去掉 `[..]` 和 `:free` 这样的标签。 */
export const keyOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, "")
    .replace(/:[^/:]*$/, "")
    .trim();

/**
 * 把同一个模型在各个平台的条目合成一组。key 为空的丢掉。
 * 没有 canonical 的条目(平台自己的模型)只在这个平台是个厂商(别的条目的 canonical 前缀里出现过)时留下:
 * 转售平台自己单列的、不知道是谁家的模型,拿不准厂商,价格也只是那个平台的价,不要。
 */
export function groupEntries(entries: ReadonlyArray<DevEntry>): DevGroup[] {
  const makers = new Set(
    entries.flatMap((entry) => {
      const slash = entry.canonical.indexOf("/");
      return entry.synthetic || slash <= 0 ? [] : [entry.canonical.slice(0, slash).toLowerCase()];
    }),
  );
  const groups = new Map<string, DevEntry[]>();
  for (const entry of entries) {
    if (entry.synthetic && !makers.has(entry.provider.toLowerCase())) continue;
    const list = groups.get(entry.canonical) ?? [];
    list.push(entry);
    groups.set(entry.canonical, list);
  }
  return [...groups].flatMap(([canonical, list]) => {
    const slash = canonical.indexOf("/");
    const vendor = (
      slash > 0 ? canonical.slice(0, slash) : (list[0]?.provider ?? "")
    ).toLowerCase();
    const key = keyOf(slash > 0 ? canonical.slice(slash + 1) : canonical);
    return key === "" || vendor === "" ? [] : [{ canonical, vendor, key, entries: list }];
  });
}

/** 平台是不是这家厂商自己的(而不是转售平台、订阅套餐):同名,或同名加 `-cn` 这样的区域后缀。 */
export function isFirstParty(vendor: string, provider: string): boolean {
  const own =
    provider === vendor || provider === `${vendor}-cn` || provider.startsWith(`${vendor}-`);
  return own && !/(plan|token)/.test(provider);
}

/** 出现最多的值(JSON 比较);并列时取靠前的。 */
function mode<T>(values: ReadonlyArray<T>): T | undefined {
  const counts = new Map<string, { value: T; count: number }>();
  for (const value of values) {
    const key = JSON.stringify(value);
    const entry = counts.get(key);
    if (entry === undefined) counts.set(key, { value, count: 1 });
    else entry.count++;
  }
  let best: { value: T; count: number } | undefined;
  for (const entry of counts.values())
    if (best === undefined || entry.count > best.count) best = entry;
  return best?.value;
}

/** 第一方有值就用第一方(先同名平台,再区域版),否则取各平台里出现最多的。 */
function pick<T>(group: DevGroup, get: (entry: DevEntry) => T | undefined): T | undefined {
  const own = group.entries.filter((entry) => isFirstParty(group.vendor, entry.provider));
  const exact = own.filter((entry) => entry.provider === group.vendor);
  for (const list of [exact, own]) {
    const values = list.flatMap((entry) => {
      const value = get(entry);
      return value === undefined ? [] : [value];
    });
    if (values.length > 0) return mode(values);
  }
  return mode(
    group.entries.flatMap((entry) => {
      const value = get(entry);
      return value === undefined ? [] : [value];
    }),
  );
}

export function kindOf(
  key: string,
  input: ReadonlyArray<Modality> | undefined,
  output: ReadonlyArray<Modality> | undefined,
): ModelKind {
  if (/embed/.test(key)) return "embedding";
  if (output !== undefined && !output.includes("text")) {
    if (output.includes("image")) return "image-generation";
    if (output.includes("video")) return "video-generation";
    if (output.includes("audio")) return "text-to-speech";
  }
  if (input?.length === 1 && input[0] === "audio" && output?.includes("text") === true)
    return "speech-to-text";
  return "chat";
}

/**
 * 价格:第一方标了就用第一方的(标 0 是免费或订阅,不当价格);没有第一方价格就不录
 * (转售平台的价格各家不一样,不当官方价用;查不到价的由 LiteLLM 的价格兜底,见 `litellm.ts`)。
 * 缓存价写 0 多半是"没有单独的缓存价"(不是免费):不录,统计时按输入价算。
 */
export function pickPrice(group: DevGroup): ModelRow["price"] {
  const own = group.entries.filter(
    (entry) =>
      isFirstParty(group.vendor, entry.provider) &&
      entry.cost?.input !== undefined &&
      entry.cost.output !== undefined,
  );
  const first = own.find((entry) => entry.provider === group.vendor) ?? own[0];
  if (first?.cost === undefined) return undefined;
  const { input, output, cacheRead, cacheWrite } = first.cost;
  if (!input || !output) return undefined;
  return {
    input,
    output,
    ...(!cacheRead ? {} : { cacheRead }),
    ...(!cacheWrite ? {} : { cacheWrite }),
  };
}

/** 一组条目 → 模型库的一行。 */
export function buildRow(group: DevGroup): ModelRow {
  const input = pick(group, (entry) => entry.input);
  const output = pick(group, (entry) => entry.output);
  const price = pickPrice(group);
  const name = pick(group, (entry) => entry.name) ?? group.key;
  const family = pick(group, (entry) => entry.family);
  // 上下文和最大输出要来自同一个平台的同一条(各取各的会凑出"输出比上下文还大"):
  // 有成对的就取成对的(第一方优先,否则出现最多的),没有成对的各取各的;最后输出超过上下文的丢掉
  // (models.dev 自己也有写错的,宁可不录)
  const limits = pick(group, (entry) =>
    entry.context !== undefined && entry.maxOutput !== undefined
      ? { context: entry.context, maxOutput: entry.maxOutput }
      : undefined,
  );
  const contextWindow = limits?.context ?? pick(group, (entry) => entry.context);
  const pickedOutput = limits?.maxOutput ?? pick(group, (entry) => entry.maxOutput);
  const maxOutput =
    pickedOutput !== undefined && contextWindow !== undefined && pickedOutput > contextWindow
      ? undefined
      : pickedOutput;
  const reasoning = pick(group, (entry) => entry.reasoning);
  // 转售平台常给不会思考的模型也标一套强度:自己说不会思考就不留
  const thinkingLevels = reasoning === false ? undefined : pick(group, (entry) => entry.efforts);
  const knowledgeCutoff = pick(group, (entry) => entry.knowledge);
  const own = group.entries.filter((entry) => isFirstParty(group.vendor, entry.provider));
  const releaseDate = [...(own.length > 0 ? own : group.entries)]
    .flatMap((entry) => (entry.releaseDate === undefined ? [] : [entry.releaseDate]))
    .sort()[0];
  const status = pick(group, (entry) => entry.deprecated) === true ? "deprecated" : "active";
  return {
    model: group.key,
    name,
    vendor: group.vendor,
    kind: kindOf(group.key, input, output),
    status,
    ...(family === undefined ? {} : { family }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutput === undefined ? {} : { maxOutput }),
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(thinkingLevels === undefined ? {} : { thinkingLevels }),
    ...(price === undefined ? {} : { price }),
    ...(releaseDate === undefined ? {} : { releaseDate }),
    ...(knowledgeCutoff === undefined ? {} : { knowledgeCutoff }),
  };
}

const DATE_SUFFIX = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;

const samePrice = (a: ModelRow["price"], b: ModelRow["price"]): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * 整份 models.dev 的 api.json → 模型库。同一个 key 被不同厂商争抢时留平台最多的那个。
 * 带日期的写法(`claude-haiku-4-5-20251001`)在查价和补全里本来就认"名字 + 日期":
 * 不带日期的那个在、价格也一样就不另起一行;价格不一样的(`gpt-4o-2024-05-13`)才单独留着。
 */
export function modelDataFromModelsDev(raw: unknown): ModelData {
  const chosen = new Map<string, DevGroup>();
  for (const group of groupEntries(flatten(raw))) {
    const same = chosen.get(group.key);
    if (same === undefined || group.entries.length > same.entries.length)
      chosen.set(group.key, group);
  }
  const rows = new Map([...chosen].map(([key, group]) => [key, buildRow(group)] as const));
  const kept = [...rows.values()].filter((row) => {
    const base = row.model.replace(DATE_SUFFIX, "");
    const baseRow = base === row.model ? undefined : rows.get(base);
    return baseRow === undefined || !samePrice(baseRow.price, row.price);
  });
  kept.sort((a, b) => a.vendor.localeCompare(b.vendor) || a.model.localeCompare(b.model));
  return { models: kept, aliases: [] };
}
