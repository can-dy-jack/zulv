import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  EMPTY_MODEL_DATA,
  LITELLM_URL,
  MODELS_DEV_URL,
  SNAPSHOT_VERSION,
  defaultSnapshotPath,
  fallbackPricesFromLitellm,
  keepRetired,
  modelDataFromModelsDev,
  parseSnapshot,
  type FallbackPrice,
  type ModelData,
  type ModelSnapshot,
} from "@zulv/models";
import { createPricingResolver, priceTableOf, type ModelPricing } from "@zulv/usage";

/**
 * 模型库:价格(统计估算金额用)和模型能力(上下文、模态、思考强度,补全 agent 没说的)。
 * 数据来自 models.dev(能力和第一方价格)和 LiteLLM(兜底价格),整理成一份快照(`packages/models`):
 * 随客户端带一份,运行时在后台联网拉新的、存进本地缓存再换上;联网失败不影响别的功能。
 */
export type ModelOrigin =
  | { readonly kind: "empty" }
  | { readonly kind: "bundled" | "cache" | "network"; readonly fetchedAt: string };

export interface ModelBook {
  /** 当前的能力数据(刷新后会变)。 */
  readonly data: ModelData;
  /** 查一个模型的价(没有就是 null,不猜)。函数本身不变,刷新后查到的是新数据。 */
  readonly resolvePricing: (model: string) => ModelPricing | null;
  readonly origin: ModelOrigin;
  readonly snapshot: ModelSnapshot | null;
  /** 数据换了(刷新完)时调用;返回取消订阅的函数。 */
  subscribe(listener: () => void): () => void;
  replace(snapshot: ModelSnapshot, origin: ModelOrigin): void;
}

/** 价格表:模型库里的第一方价格优先,查不到的再用 LiteLLM 的;别名查价和主名字一样。 */
function pricingOf(data: ModelData, fallback: ReadonlyArray<FallbackPrice>) {
  const priced = data.models.flatMap((row) =>
    row.price === undefined ? [] : [{ model: row.model, ...row.price }],
  );
  const byModel = new Map(priced.map((entry) => [entry.model, entry]));
  const aliased = data.aliases.flatMap(({ alias, model }) => {
    const entry = byModel.get(model);
    return entry === undefined ? [] : [{ ...entry, model: alias }];
  });
  return createPricingResolver(priceTableOf([...fallback, ...aliased, ...priced]));
}

export function createModelBook(
  data: ModelData = EMPTY_MODEL_DATA,
  fallbackPrices: ReadonlyArray<FallbackPrice> = [],
  origin: ModelOrigin = { kind: "empty" },
): ModelBook {
  let current = { data, origin, snapshot: null as ModelSnapshot | null };
  let resolve = pricingOf(data, fallbackPrices);
  const listeners = new Set<() => void>();
  return {
    get data() {
      return current.data;
    },
    get origin() {
      return current.origin;
    },
    get snapshot() {
      return current.snapshot;
    },
    resolvePricing: (model) => resolve(model),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    replace(snapshot, next) {
      current = { data: snapshot.data, origin: next, snapshot };
      resolve = pricingOf(snapshot.data, snapshot.fallbackPrices);
      for (const listener of listeners) listener();
    },
  };
}

/** 快照文件(gzip 的 JSON);读不了、结构不对是 null。 */
export function readSnapshotFile(path: string): ModelSnapshot | null {
  try {
    return parseSnapshot(gunzipSync(readFileSync(path)).toString("utf8"));
  } catch {
    return null;
  }
}

/** 先写临时文件再改名:写到一半断了也不会留下半份。 */
export function writeSnapshotFile(path: string, snapshot: ModelSnapshot): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, gzipSync(JSON.stringify(snapshot)));
  renameSync(temp, path);
}

/**
 * 随客户端带的快照在哪:`ZULV_MODELS_SNAPSHOT` > 和这个程序放在一起的 `models-snapshot.json.gz`
 * (打包后:和编出来的 server/bin.mjs 同目录,由桌面版的 package.mjs 拷进去)> 源码里的 `packages/models/data/snapshot.json.gz`。
 */
export function findBundledSnapshot(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env.ZULV_MODELS_SNAPSHOT,
    join(dirname(fileURLToPath(import.meta.url)), "models-snapshot.json.gz"),
    defaultSnapshotPath(),
  ];
  return candidates.find((path) => path !== undefined && path !== "" && existsSync(path)) ?? null;
}

export interface LoadOptions {
  /** 联网拉到的数据存在哪;不传就不读也不写缓存。 */
  readonly cachePath?: string;
  readonly bundledPath?: string | null;
}

/**
 * 启动时同步读:本地缓存和随客户端带的快照取新的那份(新版本带的可能比旧缓存新)。
 * 两份都没有或读不了只警告并退回空的(统计里的金额都是"未定价"),别的功能照常。
 */
export function loadModelBook({
  cachePath,
  bundledPath = findBundledSnapshot(),
}: LoadOptions = {}): ModelBook {
  const cached = cachePath === undefined ? null : readSnapshotFile(cachePath);
  const bundled = bundledPath === null ? null : readSnapshotFile(bundledPath);
  const best =
    cached !== null && (bundled === null || cached.fetchedAt >= bundled.fetchedAt)
      ? ({ snapshot: cached, kind: "cache" } as const)
      : bundled !== null
        ? ({ snapshot: bundled, kind: "bundled" } as const)
        : null;
  const book = createModelBook();
  if (best === null) {
    console.warn("models: no model data found, running without model prices and capabilities");
    return book;
  }
  book.replace(best.snapshot, { kind: best.kind, fetchedAt: best.snapshot.fetchedAt });
  return book;
}

export const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 120_000;

async function fetchJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as unknown;
}

export interface RefreshOptions {
  readonly cachePath?: string;
  /** 数据超过这么久才重新拉(毫秒),默认 7 天。 */
  readonly maxAgeMs?: number;
  readonly fetcher?: typeof fetch;
  readonly now?: () => Date;
}

/**
 * 数据不新了就联网拉 models.dev 和 LiteLLM,整理成快照换上并存进缓存。
 * models.dev 拉不到就整个放弃(保留现有数据);只有 LiteLLM 拉不到就沿用现有的兜底价格。
 * 从不抛错:失败只警告,返回 `"failed"`。
 */
export async function refreshModelBook(
  book: ModelBook,
  {
    cachePath,
    maxAgeMs = REFRESH_AFTER_MS,
    fetcher = fetch,
    now = () => new Date(),
  }: RefreshOptions = {},
): Promise<"fresh" | "updated" | "failed"> {
  const current = book.snapshot;
  if (current !== null && now().getTime() - Date.parse(current.fetchedAt) < maxAgeMs)
    return "fresh";
  try {
    const modelsDev = await fetchJson(MODELS_DEV_URL, fetcher);
    const data = modelDataFromModelsDev(modelsDev);
    if (data.models.length === 0) throw new Error("models.dev answered with no models");
    let fallbackPrices: ReadonlyArray<FallbackPrice>;
    try {
      fallbackPrices = fallbackPricesFromLitellm(await fetchJson(LITELLM_URL, fetcher));
      if (fallbackPrices.length === 0) throw new Error("LiteLLM answered with no prices");
    } catch (error) {
      console.warn("models: could not refresh the LiteLLM prices, keeping the current ones", error);
      fallbackPrices = current?.fallbackPrices ?? [];
    }
    const next = keepRetired(current, {
      version: SNAPSHOT_VERSION,
      fetchedAt: now().toISOString(),
      data,
      fallbackPrices,
    });
    if (cachePath !== undefined) writeSnapshotFile(cachePath, next);
    book.replace(next, { kind: "network", fetchedAt: next.fetchedAt });
    return "updated";
  } catch (error) {
    console.warn("models: could not refresh the model data, keeping the current data", error);
    return "failed";
  }
}
