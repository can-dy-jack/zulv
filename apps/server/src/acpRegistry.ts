import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * ACP 官方 Registry(照 Dispatch 的 AcpRegistrySupport):拉 registry.json、校验、搜索。
 * zulv 只支持 npx 分发的 agent(装到自己的目录);binary / uvx 的搜索时直接跳过。
 */
const REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const MAX_REGISTRY_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
/** 搜索复用这么久以内拉到的索引;prepare 总是拉最新的。 */
const SEARCH_MAX_AGE_MS = 5 * 60_000;
const MAX_AGENTS = 512;
const DEFAULT_SEARCH_LIMIT = 20;

export interface RegistryAgent {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly authors: ReadonlyArray<string>;
  readonly website: string | null;
  readonly repository: string | null;
  /** npm 包名(不含版本)。 */
  readonly package: string;
  /** 精确版本(registry 里 `name@x.y.z` 的版本,去掉前缀 v)。 */
  readonly packageVersion: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION = "v?[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?";
const NPX_PACKAGE = new RegExp(`^(@[^/@\\s]+/[^@\\s]+|[a-z0-9][a-z0-9._-]*)@(${VERSION})$`, "i");
const AGENT_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.length <= max ? value : null;

/** 只接受 https、没有内嵌凭据的链接。 */
function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === ""
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** 一条记录合法且有 npx 分发才返回;其余(格式不对、只有 binary/uvx)都当没有。 */
export function parseRegistryAgent(raw: unknown): RegistryAgent | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 128);
  const name = text(raw.name, 160)?.trim();
  const version = text(raw.version, 128);
  const description = text(raw.description, 1024) ?? "";
  if (id === null || !ID_PATTERN.test(id) || !name || version === null) return null;
  if (!AGENT_VERSION.test(version)) return null;
  const distribution = raw.distribution;
  const npx = isRecord(distribution) ? distribution.npx : undefined;
  if (!isRecord(npx) || typeof npx.package !== "string" || npx.package.length > 256) return null;
  const match = NPX_PACKAGE.exec(npx.package);
  if (match === null) return null;
  const args = Array.isArray(npx.args) ? npx.args : [];
  if (args.length > 64 || !args.every((arg) => typeof arg === "string" && arg.length <= 1024))
    return null;
  const env: Record<string, string> = {};
  if (isRecord(npx.env))
    for (const [key, value] of Object.entries(npx.env)) {
      if (key.length > 256 || typeof value !== "string" || value.length > 1024) return null;
      env[key] = value;
    }
  const authors = Array.isArray(raw.authors)
    ? raw.authors.filter((author): author is string => typeof author === "string").slice(0, 16)
    : [];
  return {
    id,
    name,
    version,
    description,
    authors,
    website: httpsUrl(raw.website),
    repository: httpsUrl(raw.repository),
    package: match[1]!,
    packageVersion: match[2]!.replace(/^v/i, ""),
    args: args as string[],
    env,
  };
}

/** 搜索排名,越小越靠前;不匹配返回 undefined(照 Dispatch 的 searchRank)。 */
export function searchRank(agent: RegistryAgent, query: string): number | undefined {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return 100;
  const id = agent.id.toLowerCase();
  const name = agent.name.toLowerCase();
  const authors = agent.authors.join(" ").toLowerCase();
  const description = agent.description.toLowerCase();
  const terms = normalized.split(/\s+/);
  if (id === normalized || name === normalized) return 0;
  if (id.startsWith(normalized) || name.startsWith(normalized)) return 10;
  const identityTokens = `${id} ${name}`.split(/[^a-z0-9]+/).filter(Boolean);
  if (terms.every((term) => identityTokens.some((token) => token.startsWith(term)))) return 20;
  if (terms.every((term) => id.includes(term) || name.includes(term))) return 30;
  if (terms.every((term) => authors.includes(term))) return 40;
  if (terms.every((term) => `${id} ${name} ${authors} ${description}`.includes(term))) return 50;
  return undefined;
}

/**
 * 官方 Registry 还没收录、由 zulv 补充的 npx 类 ACP agent(版本取发布满一周的稳定版);
 * 远端索引里已经出现同 id 的条目时以远端为准。
 */
export const SUPPLEMENTAL_AGENTS: ReadonlyArray<RegistryAgent> = [
  {
    id: "command-code",
    name: "Command Code",
    version: "1.93.6",
    description: "Coding agent CLI (cmd) that continuously learns your taste of writing code.",
    authors: ["Command Code"],
    website: "https://commandcode.ai",
    repository: "https://github.com/CommandCodeAI/command-code",
    package: "command-code",
    packageVersion: "1.93.6",
    args: ["acp"],
    env: {},
  },
];

export interface AcpRegistryOptions {
  /** 测试注入;默认全局 `fetch`。 */
  readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  /** 拉到的索引存一份在这里,离线时兜底。 */
  readonly cachePath?: string;
  readonly now?: () => number;
  /** 合并到远端索引后的补充条目(同 id 以远端为准);默认在未注入 `fetch` 时启用 `SUPPLEMENTAL_AGENTS`。 */
  readonly supplemental?: ReadonlyArray<RegistryAgent>;
}

export interface AcpRegistry {
  /** `fresh` 总是重新拉取;否则复用 5 分钟内的。拉不到就用磁盘上的旧副本,都没有就抛错。 */
  agents(options?: { readonly fresh?: boolean }): Promise<ReadonlyArray<RegistryAgent>>;
  search(
    query: string,
    options?: { readonly limit?: number; readonly exclude?: ReadonlySet<string> },
  ): Promise<ReadonlyArray<RegistryAgent>>;
  find(id: string, options?: { readonly fresh?: boolean }): Promise<RegistryAgent | null>;
  /** 索引里某个条目的版本(不限分发方式,binary / uvx 的也有);没有这个条目就是 null。 */
  version(id: string, options?: { readonly fresh?: boolean }): Promise<string | null>;
}
interface RegistryIndex {
  readonly agents: ReadonlyArray<RegistryAgent>;
  /** 所有合法条目的 id → 版本,包括 zulv 不支持安装的 binary / uvx 分发。 */
  readonly versions: ReadonlyMap<string, string>;
}

export function createAcpRegistry(options: AcpRegistryOptions = {}): AcpRegistry {
  const {
    fetch: doFetch = (url, init) => fetch(url, init),
    cachePath,
    now = Date.now,
    supplemental = options.fetch === undefined ? SUPPLEMENTAL_AGENTS : [],
  } = options;
  let cached: { readonly at: number; readonly index: RegistryIndex } | null = null;
  let inflight: Promise<RegistryIndex> | null = null;

  const merge = (remote: ReadonlyArray<RegistryAgent>): ReadonlyArray<RegistryAgent> => {
    if (supplemental.length === 0) return remote;
    const ids = new Set(remote.map((agent) => agent.id));
    return [...remote, ...supplemental.filter((agent) => !ids.has(agent.id))];
  };

  const decode = (json: string): RegistryIndex => {
    const parsed = JSON.parse(json) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.agents))
      throw new Error("The ACP Registry has an unexpected format.");
    const entries = parsed.agents.slice(0, MAX_AGENTS);
    const versions = new Map<string, string>();
    for (const raw of entries) {
      if (!isRecord(raw)) continue;
      const id = text(raw.id, 128);
      const version = text(raw.version, 128);
      if (id !== null && ID_PATTERN.test(id) && version !== null && AGENT_VERSION.test(version))
        versions.set(id, version);
    }
    const agents = merge(entries.flatMap((raw) => parseRegistryAgent(raw) ?? []));
    for (const agent of agents) if (!versions.has(agent.id)) versions.set(agent.id, agent.version);
    return { agents, versions };
  };

  const download = async (): Promise<RegistryIndex> => {
    const response = await doFetch(REGISTRY_URL, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`The ACP Registry answered ${response.status}.`);
    const body = await response.text();
    if (body.length > MAX_REGISTRY_BYTES)
      throw new Error("The ACP Registry response is too large.");
    const index = decode(body);
    if (cachePath !== undefined)
      try {
        mkdirSync(dirname(cachePath), { recursive: true });
        writeFileSync(cachePath, body);
      } catch {
        // 存不下只是少了离线兜底
      }
    return index;
  };

  const load = async (fresh: boolean): Promise<RegistryIndex> => {
    if (!fresh && cached !== null && now() - cached.at < SEARCH_MAX_AGE_MS) return cached.index;
    inflight ??= download()
      .catch((error: unknown) => {
        if (cachePath !== undefined)
          try {
            return decode(readFileSync(cachePath, "utf8"));
          } catch {
            // 没有可用的旧副本:抛原来的错误
          }
        throw error instanceof Error ? error : new Error(String(error));
      })
      .then((index) => {
        cached = { at: now(), index };
        return index;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  return {
    agents: async ({ fresh = false } = {}) => (await load(fresh)).agents,
    async search(query, { limit = DEFAULT_SEARCH_LIMIT, exclude = new Set() } = {}) {
      const ranked = (await load(false)).agents.flatMap((agent) => {
        const rank = exclude.has(agent.id) ? undefined : searchRank(agent, query);
        return rank === undefined ? [] : [{ agent, rank }];
      });
      ranked.sort(
        (a, b) =>
          a.rank - b.rank ||
          compare(a.agent.name.toLowerCase(), b.agent.name.toLowerCase()) ||
          compare(a.agent.id, b.agent.id),
      );
      return ranked.slice(0, limit).map(({ agent }) => agent);
    },
    async find(id, { fresh = false } = {}) {
      return (await load(fresh)).agents.find((agent) => agent.id === id) ?? null;
    },
    async version(id, { fresh = false } = {}) {
      return (await load(fresh)).versions.get(id) ?? null;
    },
  };
}
