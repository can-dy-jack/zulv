import type { Modality, ModelCapabilities } from "@zulv/contracts";
import type { ModelData } from "@zulv/models";

// 模型能力的补全来源:模型库(models.dev 整理出的快照,见 `apps/server/src/models`)。
// 只补 agent 自己没说的字段,所以优先级最低;匹配不上就不补(不猜)。

/** 一条:只留补全用得上的字段。`provider` 是模型库里的厂商(vendor),agent 预设按它缩小查找范围。 */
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
  /** 预设给的厂商提示;没有就在所有厂商里找。 */
  readonly providers?: ReadonlyArray<string> | undefined;
}

export interface CatalogIndex {
  lookup(query: CatalogQuery): CatalogEntry | null;
  readonly size: number;
}

export type ModelCatalog = CatalogIndex;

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

/**
 * Bedrock 这类平台把模型写成 `区域.厂商.模型-v1:0`(`us.anthropic.claude-opus-4-8-v1:0`):
 * 去掉区域、厂商和版本尾巴剩下的就是模型名。只认已知的厂商,免得把 `gpt-5.6-luna` 这样带点的名字拆坏。
 */
const PLATFORM_MAKERS =
  "anthropic|amazon|meta|mistral|openai|moonshotai|xai|zai|google|nvidia|deepseek|qwen|cohere|writer|ai21|minimax";
const PLATFORM_ID = new RegExp(
  `^(?:(?:us-gov|us|eu|apac|au|ca|global|in|jp)\\.)?(?:${PLATFORM_MAKERS})\\.(.+?)(?:-v\\d+(?::\\d+)?|-\\d+:\\d+)?$`,
  "i",
);
const platformModel = (id: string): string | undefined => PLATFORM_ID.exec(id)?.[1];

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
    // `provider/model`:前缀是模型库里有的厂商就限定在它里面
    const slash = query.id.indexOf("/");
    const prefix = slash > 0 ? query.id.slice(0, slash).toLowerCase() : undefined;
    const prefixed = prefix !== undefined && byProvider.has(prefix);
    const rest = prefixed ? query.id.slice(slash + 1) : query.id;
    const scope = prefixed ? [prefix] : [...(query.providers ?? [])];
    const keys = [normalizeModelKey(rest)];
    const tail = rest.split("/").pop();
    if (tail !== undefined && tail !== rest) keys.push(normalizeModelKey(tail));
    // 整个 id、最后一段都认不出来时,再按平台的写法(Bedrock)拆一次
    for (const id of tail === undefined ? [rest] : [rest, tail]) {
      const core = platformModel(id);
      if (core !== undefined) keys.push(normalizeModelKey(core));
    }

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
    // 前缀常常是转售平台或客户端的名字(`opencode/deepseek-v4-pro`),模型不在这家厂商名下时,去掉前缀在整个库里再找
    return prefixed ? lookup({ ...query, id: rest }) : null;
  };
  return { lookup, size: entries.length };
}

/** 补全用的能力(只含模型库里有的字段)。 */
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

/** 模型库的行 → 查找用的条目;别名各自一条(id 是别名,内容同主名字)。 */
export function catalogEntriesOf(data: ModelData): CatalogEntry[] {
  const entries = data.models.map((row): CatalogEntry => ({
    provider: row.vendor,
    id: row.model,
    name: row.name,
    ...(row.reasoning === undefined ? {} : { reasoning: row.reasoning }),
    ...(row.thinkingLevels === undefined ? {} : { efforts: row.thinkingLevels }),
    ...(row.input === undefined ? {} : { input: row.input }),
    ...(row.output === undefined ? {} : { output: row.output }),
    ...(row.contextWindow === undefined ? {} : { context: row.contextWindow }),
    ...(row.maxOutput === undefined ? {} : { maxOutput: row.maxOutput }),
  }));
  const byModel = new Map(entries.map((entry) => [entry.id, entry]));
  return [
    ...entries,
    ...data.aliases.flatMap(({ alias, model }) => {
      const entry = byModel.get(model);
      return entry === undefined ? [] : [{ ...entry, id: alias }];
    }),
  ];
}

export function createModelCatalog(data: ModelData): ModelCatalog {
  return createCatalogIndex(catalogEntriesOf(data));
}

/** 跟着模型库走的补全:库在后台刷新、换了数据以后,下一次查就用新的。 */
export function createLiveModelCatalog(book: {
  readonly data: ModelData;
  subscribe(listener: () => void): () => void;
}): ModelCatalog {
  let current = createModelCatalog(book.data);
  book.subscribe(() => {
    current = createModelCatalog(book.data);
  });
  return {
    lookup: (query) => current.lookup(query),
    get size() {
      return current.size;
    },
  };
}
