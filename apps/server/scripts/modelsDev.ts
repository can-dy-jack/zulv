import type { DatabaseSync } from "node:sqlite";
import {
  MODALITIES,
  type Modality,
  type ModelData,
  type ModelKind,
  type ModelRow,
  type ModelStatus,
} from "@zulv/models";
import {
  catalogEntriesOf,
  createCatalogIndex,
  type CatalogEntry,
} from "../src/agents/modelCatalog.ts";

// 开发者用的工具(不随客户端发,运行时也不联网):把 models.dev 的数据导成模型库的"草稿"行,
// 再由人去核对、修改。入口是 `import-models-dev.ts`,这里是纯逻辑(除了最后写库的 `writeDrafts`)。
//
// models.dev 一个模型会被几十个转售平台各列一遍(价格还差很多),所以先按 `canonical_model_id`
// (`厂商/模型`)把它们合成一组,一组一行:厂商取前缀,没有 canonical 的第一方条目按"平台/id"补一个,
// 才能和转售平台的同一个模型合到一起。

export interface DevEntry {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly canonical: string;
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

/** 把同一个模型在各个平台的条目合成一组。key 为空的丢掉。 */
export function groupEntries(entries: ReadonlyArray<DevEntry>): DevGroup[] {
  const groups = new Map<string, DevEntry[]>();
  for (const entry of entries) {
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

interface PricePick {
  readonly price?: NonNullable<ModelRow["price"]>;
  readonly note?: string;
}

/**
 * 价格:第一方标了就用第一方的(标 0 是免费或订阅,不当价格);没有第一方价格默认不录
 * (转售平台各家价格差很多,拿来算金额会误导);`resellerPrices` 打开才取转售平台里价格居中的那一条
 * (整条一起拿,不拼凑),并写明这不是官方价。0 价的转售条目(订阅套餐、免费档)不参与。
 */
export function pickPrice(group: DevGroup, resellerPrices = false): PricePick {
  const priced = (entry: DevEntry) =>
    entry.cost?.input !== undefined && entry.cost.output !== undefined;
  const own = group.entries.filter(
    (entry) => isFirstParty(group.vendor, entry.provider) && priced(entry),
  );
  const first = own.find((entry) => entry.provider === group.vendor) ?? own[0];
  const toPrice = (entry: DevEntry): NonNullable<ModelRow["price"]> => ({
    input: entry.cost!.input!,
    output: entry.cost!.output!,
    // models.dev 里缓存价写 0 多半是"没有单独的缓存价"(不是免费):不录,统计时按输入价算
    ...(!entry.cost!.cacheRead ? {} : { cacheRead: entry.cost!.cacheRead }),
    ...(!entry.cost!.cacheWrite ? {} : { cacheWrite: entry.cost!.cacheWrite }),
  });
  if (first !== undefined) {
    const price = toPrice(first);
    return price.input > 0 && price.output > 0
      ? { price, note: `价格取自 ${first.provider}` }
      : { note: `${first.provider} 标的价格是 0(免费或订阅),价格没录` };
  }
  const resale = group.entries
    .filter((entry) => priced(entry) && entry.cost!.input! > 0 && entry.cost!.output! > 0)
    .sort((a, b) => a.cost!.input! - b.cost!.input! || a.cost!.output! - b.cost!.output!);
  if (resale.length === 0) return {};
  if (!resellerPrices)
    return { note: `没有第一方价格,价格没录(转售平台的价格各家不一样,不当官方价用)` };
  const median = resale[Math.floor((resale.length - 1) / 2)]!;
  const lo = resale[0]!.cost!.input!;
  const hi = resale[resale.length - 1]!.cost!.input!;
  return {
    price: toPrice(median),
    note: `没有第一方价格:取的是 ${resale.length} 个转售平台里居中的(输入价 ${lo}–${hi}),不是官方价`,
  };
}

/** 一组条目 → 模型库的一行草稿(`verifiedAt` 留空 = 还没核对)。 */
export function buildDraft(group: DevGroup, importedOn: string, resellerPrices = false): ModelRow {
  const input = pick(group, (entry) => entry.input);
  const output = pick(group, (entry) => entry.output);
  const { price, note: priceNote } = pickPrice(group, resellerPrices);
  const name = pick(group, (entry) => entry.name) ?? group.key;
  const family = pick(group, (entry) => entry.family);
  // 上下文和最大输出要来自同一个平台的同一条(各取各的会凑出"输出比上下文还大"):
  // 有成对的就取成对的(第一方优先,否则出现最多的),没有成对的各取各的;最后输出超过上下文的丢掉
  // (models.dev 自己也有写错的,宁可不录,留给人核对)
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
  const thinkingLevels = pick(group, (entry) => entry.efforts);
  const knowledgeCutoff = pick(group, (entry) => entry.knowledge);
  const own = group.entries.filter((entry) => isFirstParty(group.vendor, entry.provider));
  const releaseDate = [...(own.length > 0 ? own : group.entries)]
    .flatMap((entry) => (entry.releaseDate === undefined ? [] : [entry.releaseDate]))
    .sort()[0];
  const deprecated = pick(group, (entry) => entry.deprecated);
  const status: ModelStatus = deprecated === true ? "deprecated" : "active";
  const notes = [
    `草稿:${importedOn} 从 models.dev 导入(${group.entries.length} 个平台),没有核对官方页`,
    ...(priceNote === undefined ? [] : [priceNote]),
  ];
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
    source: "models.dev (import draft)",
    sourceUrl: "https://models.dev/",
    note: notes.join(";"),
  };
}

const DATE_SUFFIX = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;

export interface GapQuery {
  readonly id: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
}

export interface ImportPlan {
  readonly rows: ReadonlyArray<ModelRow>;
  readonly aliases: ReadonlyArray<{ readonly alias: string; readonly model: string }>;
  /** 要导入、但库里已经有同名 key 的(不覆盖)。 */
  readonly existing: ReadonlyArray<string>;
  /** 查不到(models.dev 里也没有)的 id,只能手动补。 */
  readonly unmatched: ReadonlyArray<string>;
  /** 同一个 key 被不同组争抢,只留了平台最多的那个。 */
  readonly conflicts: ReadonlyArray<string>;
}

export interface PlanOptions {
  /** 整家厂商导入(canonical 前缀)。 */
  readonly vendors?: ReadonlyArray<string>;
  /** agent 报的模型:库里没有的会去 models.dev 里找,找到就导入。 */
  readonly queries?: ReadonlyArray<GapQuery>;
  readonly importedOn: string;
  /** 没有第一方价格时也取转售平台的中位数(默认不取)。 */
  readonly resellerPrices?: boolean;
}

/**
 * 算出要往库里加什么:不动已有的行,只加新的草稿行;
 * 按 agent 的模型导入时,再检查导入之后它们真的能被查到,查不到的补一条别名(转售平台自己的 id 写法)。
 */
export function planImport(
  raw: unknown,
  current: ModelData,
  { vendors = [], queries = [], importedOn, resellerPrices = false }: PlanOptions,
): ImportPlan {
  const groups = groupEntries(flatten(raw));
  const byEntry = new Map<string, DevGroup>();
  for (const group of groups)
    for (const entry of group.entries) byEntry.set(`${entry.provider}\0${entry.id}`, group);

  const chosen = new Map<string, DevGroup>();
  const conflicts: string[] = [];
  const choose = (group: DevGroup) => {
    const same = chosen.get(group.key);
    if (same === undefined || same.canonical === group.canonical) {
      chosen.set(group.key, group);
      return;
    }
    conflicts.push(`${group.key}: ${same.canonical} / ${group.canonical}`);
    if (group.entries.length > same.entries.length) chosen.set(group.key, group);
  };

  const wanted = new Set(vendors.map((vendor) => vendor.toLowerCase()));
  for (const group of groups) if (wanted.has(group.vendor)) choose(group);

  const currentIndex = createCatalogIndex(catalogEntriesOf(current));
  const devIndex = createCatalogIndex(
    flatten(raw).map((entry): CatalogEntry => ({
      provider: entry.provider,
      id: entry.id,
      name: entry.name,
    })),
  );
  const unmatched: string[] = [];
  const viaQuery = new Map<string, DevGroup>();
  for (const query of queries) {
    if (currentIndex.lookup(query) !== null) continue;
    const hit = devIndex.lookup(query);
    const group = hit === null ? undefined : byEntry.get(`${hit.provider}\0${hit.id}`);
    if (group === undefined) unmatched.push(query.id);
    else {
      choose(group);
      viaQuery.set(query.id, group);
    }
  }

  const existingKeys = new Set(current.models.map((row) => row.model));
  const existing = [...chosen.keys()].filter((key) => existingKeys.has(key));
  // 带日期的写法(`claude-haiku-4-5-20251001`)在价格和补全里本来就认"名字 + 日期":
  // 不带日期的那个已经在库里(或这次一起导入)就不另起一行,只在需要时补别名
  const targetOf = (key: string): string => {
    const base = key.replace(DATE_SUFFIX, "");
    return base !== key && (existingKeys.has(base) || chosen.has(base)) ? base : key;
  };
  const rows = [...chosen.values()]
    .filter((group) => !existingKeys.has(group.key) && targetOf(group.key) === group.key)
    .map((group) => buildDraft(group, importedOn, resellerPrices))
    .sort((a, b) => a.vendor.localeCompare(b.vendor) || a.model.localeCompare(b.model));

  // 导入之后还查不到的(平台自己的 id 写法,如 bedrock 的 `au.anthropic.…`):补别名
  const after = createCatalogIndex(
    catalogEntriesOf({ models: [...current.models, ...rows], aliases: current.aliases }),
  );
  const takenAliases = new Set(current.aliases.map((entry) => entry.alias));
  const aliases: Array<{ alias: string; model: string }> = [];
  for (const query of queries) {
    const group = viaQuery.get(query.id);
    if (group === undefined || after.lookup(query) !== null) continue;
    const alias = query.id.toLowerCase();
    const model = targetOf(group.key);
    if (alias === model || existingKeys.has(alias) || takenAliases.has(alias)) continue;
    takenAliases.add(alias);
    aliases.push({ alias, model });
  }
  return { rows, aliases, existing, unmatched, conflicts };
}

/** 写进模型库(只加不改,一个事务)。要求这个库已经是新结构。 */
export function writeDrafts(db: DatabaseSync, plan: ImportPlan): void {
  const insert = db.prepare(`INSERT INTO models
    (model, name, vendor, family, kind, status, context_window, max_output, input_modalities, output_modalities,
     reasoning, thinking_levels, input_price, output_price, cache_read_price, cache_write_price,
     release_date, knowledge_cutoff, source, source_url, note, verified_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`);
  const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
  db.exec("BEGIN");
  try {
    for (const row of plan.rows)
      insert.run(
        row.model,
        row.name,
        row.vendor,
        row.family ?? null,
        row.kind,
        row.status ?? null,
        row.contextWindow ?? null,
        row.maxOutput ?? null,
        json(row.input),
        json(row.output),
        row.reasoning === undefined ? null : row.reasoning ? 1 : 0,
        json(row.thinkingLevels),
        row.price?.input ?? null,
        row.price?.output ?? null,
        row.price?.cacheRead ?? null,
        row.price?.cacheWrite ?? null,
        row.releaseDate ?? null,
        row.knowledgeCutoff ?? null,
        row.source ?? null,
        row.sourceUrl ?? null,
        row.note ?? null,
      );
    const alias = db.prepare("INSERT INTO model_aliases (alias, model) VALUES (?, ?)");
    for (const entry of plan.aliases) alias.run(entry.alias, entry.model);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
