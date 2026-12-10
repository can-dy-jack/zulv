import type { Modality, ModelCapabilities } from "@zulv/contracts";
import { nowIso, type Db } from "../persistence/db.ts";

// 模型能力的补全来源:models.dev(社区维护的模型表)。只补 agent 自己没说的字段,所以优先级最低;
// 匹配不上就不补(不猜)。拉到的整份表瘦身后存在库里,离线时照用。

const CATALOG_URL = "https://models.dev/api.json";
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const STORE_KEY = "models.dev";

const MODALITIES: ReadonlySet<string> = new Set(["text", "image", "audio", "video", "pdf"]);

/** 瘦身后的一条:只留补全用得上的字段。 */
export interface CatalogEntry {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly reasoning?: boolean;
  /** `reasoning_options` 里 effort 类的取值。 */
  readonly efforts?: ReadonlyArray<string>;
  readonly input?: ReadonlyArray<Modality>;
  readonly output?: ReadonlyArray<Modality>;
  readonly context?: number;
  readonly maxOutput?: number;
}

export interface CatalogQuery {
  /** agent 给的模型 id(可带 `provider/` 前缀)。 */
  readonly id: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  /** 预设给的 models.dev provider 提示;没有就在所有 provider 里找。 */
  readonly providers?: ReadonlyArray<string> | undefined;
}

export interface CatalogIndex {
  lookup(query: CatalogQuery): CatalogEntry | null;
  readonly size: number;
}

export interface ModelCatalog extends CatalogIndex {
  /** 缓存缺失或超过 7 天就重新拉取(`force` 总是拉);拉不到不抛错,返回是否更新了。 */
  refresh(options?: { readonly force?: boolean }): Promise<boolean>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;

const modalities = (value: unknown): Modality[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = [...new Set(value.filter((item): item is Modality => MODALITIES.has(String(item))))];
  return list.length === 0 ? undefined : list;
};

/** models.dev 的 api.json → 瘦身条目。格式不认识的条目丢掉。 */
export function slimCatalog(raw: unknown): CatalogEntry[] {
  if (!isRecord(raw)) return [];
  const entries: CatalogEntry[] = [];
  for (const [providerId, provider] of Object.entries(raw)) {
    const models = isRecord(provider) ? provider["models"] : undefined;
    if (!isRecord(models)) continue;
    for (const [key, model] of Object.entries(models)) {
      if (!isRecord(model)) continue;
      const id = typeof model["id"] === "string" ? model["id"] : key;
      const name = typeof model["name"] === "string" && model["name"] !== "" ? model["name"] : id;
      const limit = isRecord(model["limit"]) ? model["limit"] : {};
      const mods = isRecord(model["modalities"]) ? model["modalities"] : {};
      const options = Array.isArray(model["reasoning_options"]) ? model["reasoning_options"] : [];
      const efforts = options.flatMap((option) =>
        isRecord(option) && option["type"] === "effort" && Array.isArray(option["values"])
          ? option["values"].filter((value): value is string => typeof value === "string")
          : [],
      );
      const context = positive(limit["context"]);
      const maxOutput = positive(limit["output"]);
      const input = modalities(mods["input"]);
      const output = modalities(mods["output"]);
      entries.push({
        provider: providerId,
        id,
        name,
        ...(typeof model["reasoning"] === "boolean" ? { reasoning: model["reasoning"] } : {}),
        ...(efforts.length === 0 ? {} : { efforts: [...new Set(efforts)] }),
        ...(input === undefined ? {} : { input }),
        ...(output === undefined ? {} : { output }),
        ...(context === undefined ? {} : { context }),
        ...(maxOutput === undefined ? {} : { maxOutput }),
      });
    }
  }
  return entries;
}

/**
 * 把 id / 名字规整成比较用的键:小写、去 `[...]` 和 `:tag` 后缀、去日期和 latest 后缀,
 * 其余非字母数字(含版本号里的点)都当作 `-`。
 */
export function normalizeModelKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, "")
    .replace(/:[^/:]*$/, "")
    .replace(/[@-]\d{4}-?\d{2}-?\d{2}$/, "")
    .replace(/-latest$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** id 太泛,匹配上也多半是巧合。 */
const GENERIC_KEYS: ReadonlySet<string> = new Set([
  "",
  "default",
  "auto",
  "fast",
  "smart",
  "model",
]);

/** 同一个模型多个 provider 都有时,优先第一方。 */
const FIRST_PARTY = [
  "anthropic",
  "openai",
  "google",
  "xai",
  "deepseek",
  "mistral",
  "moonshotai",
  "zai",
  "alibaba",
];

const descriptionName = (description: string | undefined): string | undefined => {
  const head = description
    ?.split(" · ")[0]
    ?.replace(/\s+with\b.*$/i, "")
    .trim();
  return head === undefined || head === "" ? undefined : head;
};

export function createCatalogIndex(entries: ReadonlyArray<CatalogEntry>): CatalogIndex {
  const byProvider = new Map<string, Map<string, CatalogEntry>>();
  const byKey = new Map<string, CatalogEntry[]>();
  const byName = new Map<string, Map<string, CatalogEntry>>();
  for (const entry of entries) {
    const providerMap = byProvider.get(entry.provider) ?? new Map<string, CatalogEntry>();
    byProvider.set(entry.provider, providerMap);
    const key = normalizeModelKey(entry.id);
    if (!providerMap.has(key)) providerMap.set(key, entry);
    const bucket = byKey.get(key) ?? [];
    bucket.push(entry);
    byKey.set(key, bucket);
    const nameMap = byName.get(entry.provider) ?? new Map<string, CatalogEntry>();
    byName.set(entry.provider, nameMap);
    const nameKey = normalizeModelKey(entry.name);
    if (!nameMap.has(nameKey)) nameMap.set(nameKey, entry);
  }
  const rank = (provider: string): number => {
    const at = FIRST_PARTY.indexOf(provider);
    return at === -1 ? FIRST_PARTY.length : at;
  };

  const lookup = (query: CatalogQuery): CatalogEntry | null => {
    // `provider/model`:前缀是 models.dev 认识的 provider 就限定在它里面
    const slash = query.id.indexOf("/");
    const prefix = slash > 0 ? query.id.slice(0, slash).toLowerCase() : undefined;
    const prefixed = prefix !== undefined && byProvider.has(prefix);
    const rest = prefixed ? query.id.slice(slash + 1) : query.id;
    const scope = prefixed ? [prefix] : [...(query.providers ?? [])];
    const keys = [normalizeModelKey(rest)];
    const tail = rest.split("/").pop();
    if (tail !== undefined && tail !== rest) keys.push(normalizeModelKey(tail));

    for (const key of keys) {
      if (GENERIC_KEYS.has(key)) continue;
      for (const provider of scope) {
        const hit = byProvider.get(provider)?.get(key);
        if (hit !== undefined) return hit;
      }
      if (scope.length === 0) {
        const bucket = byKey.get(key);
        if (bucket !== undefined && bucket.length > 0)
          return [...bucket].sort((a, b) => rank(a.provider) - rank(b.provider))[0] ?? null;
      }
    }

    // 按显示名(claude 的 opus、sonnet 这类别名只能靠名字或描述里的版本号)
    const names = [query.name, descriptionName(query.description)]
      .flatMap((name) => (name === undefined ? [] : [normalizeModelKey(name)]))
      .filter((name) => !GENERIC_KEYS.has(name));
    const providers = scope.length > 0 ? scope : [...byName.keys()];
    for (const name of names)
      for (const provider of providers) {
        const nameMap = byName.get(provider);
        const hit = nameMap?.get(name);
        if (hit !== undefined) return hit;
        // 带了 provider 提示时才放宽到"名字以它结尾"(`Opus 4.8` 对 `Claude Opus 4.8`)
        if (scope.length > 0 && /\d/.test(name))
          for (const [key, entry] of nameMap ?? []) if (key.endsWith(`-${name}`)) return entry;
      }
    return null;
  };
  return { lookup, size: entries.length };
}

/** 补全用的能力(只含 models.dev 知道的字段)。 */
export function catalogCapabilities(entry: CatalogEntry): ModelCapabilities {
  return {
    ...(entry.context === undefined ? {} : { contextWindow: entry.context }),
    ...(entry.maxOutput === undefined ? {} : { maxOutput: entry.maxOutput }),
    ...(entry.input === undefined ? {} : { input: [...entry.input] }),
    ...(entry.output === undefined ? {} : { output: [...entry.output] }),
    ...(entry.reasoning === undefined ? {} : { reasoning: entry.reasoning }),
    ...(entry.efforts === undefined ? {} : { thinkingLevels: entry.efforts.map((id) => ({ id })) }),
  };
}

export interface ModelCatalogOptions {
  readonly db: Db;
  /** 测试注入;默认全局 `fetch`。 */
  readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  readonly now?: () => number;
}

export function createModelCatalog({
  db,
  fetch: doFetch = (url, init) => fetch(url, init),
  now = Date.now,
}: ModelCatalogOptions): ModelCatalog {
  let index: CatalogIndex = createCatalogIndex([]);
  let fetchedAt: number | null = null;
  let inflight: Promise<boolean> | null = null;

  const stored = db
    .prepare("SELECT json, fetched_at FROM model_catalog WHERE key = ?")
    .get(STORE_KEY) as { json: string; fetched_at: string } | undefined;
  if (stored !== undefined)
    try {
      index = createCatalogIndex(JSON.parse(stored.json) as CatalogEntry[]);
      fetchedAt = Date.parse(stored.fetched_at);
    } catch {
      // 存的东西坏了:当作没有,下次刷新会重拉
    }

  const download = async (): Promise<boolean> => {
    const response = await doFetch(CATALOG_URL, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`models.dev answered ${response.status}.`);
    const body = await response.text();
    if (body.length > MAX_BYTES) throw new Error("The models.dev response is too large.");
    const entries = slimCatalog(JSON.parse(body));
    if (entries.length === 0) throw new Error("models.dev returned no models.");
    const at = nowIso();
    db.prepare(
      `INSERT INTO model_catalog (key, json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`,
    ).run(STORE_KEY, JSON.stringify(entries), at);
    index = createCatalogIndex(entries);
    fetchedAt = Date.parse(at);
    return true;
  };

  return {
    lookup: (query) => index.lookup(query),
    get size() {
      return index.size;
    },
    refresh({ force = false } = {}) {
      if (!force && fetchedAt !== null && now() - fetchedAt < MAX_AGE_MS)
        return Promise.resolve(false);
      inflight ??= download()
        .catch(() => false)
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
  };
}
