import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BinaryTarget } from "./agentInstall.ts";

/**
 * ACP 官方 Registry(照 Dispatch 的 AcpRegistrySupport):拉 registry.json、校验、搜索。
 * zulv 支持 npx 分发(装到自己的目录)和预编译包分发(有 sha256 就校验);其余(uvx 等)照样列出,但标成暂不支持。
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
  /** `npx`:装 npm 包;`binary`:下载各平台的预编译包(有 sha256 就校验)。 */
  readonly distribution: "npx" | "binary";
  /** npm 包名(不含版本);预编译分发时是 Registry id。 */
  readonly package: string;
  /** 精确版本(registry 里 `name@x.y.z` 的版本,去掉前缀 v);预编译分发时是条目的版本。 */
  readonly packageVersion: string;
  /** npx 分发的启动参数;预编译分发的参数跟着平台走(在 `binary` 的各目标里)。 */
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  /** 预编译分发:各平台的目标(只含合法、能解压的;sha256 可能没有)。 */
  readonly binary?: Readonly<Record<string, BinaryTarget>>;
}

/** Registry 里带预编译二进制分发的条目(供内置预设手动升级用,不出现在搜索列表)。 */
export interface RegistryBinaryAgent {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly binary: Readonly<Record<string, BinaryTarget>>;
}

/** 索引里的一条记录(不论 zulv 装不装得了):不支持的也要列出来,以后一个个适配。 */
export interface RegistryListing {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly authors: ReadonlyArray<string>;
  readonly website: string | null;
  readonly repository: string | null;
  /** 记录里写了哪些分发方式(按 npx、binary、uvx 的顺序)。 */
  readonly kinds: ReadonlyArray<"npx" | "binary" | "uvx">;
  /** zulv 装得了才有。 */
  readonly agent: RegistryAgent | null;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION = "v?[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?";
const NPX_PACKAGE = new RegExp(`^(@[^/@\\s]+/[^@\\s]+|[a-z0-9][a-z0-9._-]*)@(${VERSION})$`, "i");
const AGENT_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const PLATFORM_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;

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

/** 只接受 https(本机回环 http 给测试)、没有内嵌凭据的下载链接。 */
function binaryArchiveUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.username !== "" || url.password !== "") return null;
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url.href : null;
  } catch {
    return null;
  }
}

const ARCHIVE_FORMAT = /\.(zip|tar\.gz|tgz|tar\.bz2)$/i;

/**
 * 逐个平台校验预编译包:要 https 下载地址、相对的可执行文件路径,sha256 写了就必须合法(`requireChecksum` 时必须有);
 * 解压不了的格式(裸可执行文件)、带固定环境变量的目标(下载安装没法带上)都跳过。
 */
export function parseBinaryTargets(
  rawBinary: unknown,
  { requireChecksum = false }: { readonly requireChecksum?: boolean } = {},
): Record<string, BinaryTarget> {
  const binary: Record<string, BinaryTarget> = {};
  if (!isRecord(rawBinary)) return binary;
  for (const [platform, entry] of Object.entries(rawBinary)) {
    if (!PLATFORM_KEY.test(platform) || !isRecord(entry)) continue;
    if (isRecord(entry.env) && Object.keys(entry.env).length > 0) continue;
    const archive = binaryArchiveUrl(entry.archive);
    const sha256 = entry.sha256 === undefined ? undefined : text(entry.sha256, 128)?.trim();
    const cmd = text(entry.cmd, 512)?.trim();
    if (archive === null || !cmd) continue;
    // 写了就必须是合法的;没写的(Registry 不少条目没有)只在不要求校验和时放行
    if (sha256 === undefined ? entry.sha256 !== undefined || requireChecksum : !SHA256.test(sha256))
      continue;
    if (!ARCHIVE_FORMAT.test(new URL(archive).pathname)) continue;
    if (cmd.startsWith("/") || cmd.includes("..") || cmd.includes("\\")) continue;
    let args: string[] | undefined;
    if (entry.args !== undefined) {
      if (
        !Array.isArray(entry.args) ||
        entry.args.length > 64 ||
        !entry.args.every((arg) => typeof arg === "string" && arg.length <= 1024)
      )
        continue;
      args = entry.args as string[];
    }
    binary[platform] = {
      archive,
      ...(sha256 === undefined ? {} : { sha256: sha256.toLowerCase() }),
      cmd,
      ...(args === undefined ? {} : { args }),
    };
  }
  return binary;
}

/** 一条记录合法且有预编译二进制分发(至少一个平台合法)才返回。 */
export function parseRegistryBinaryAgent(raw: unknown): RegistryBinaryAgent | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 128);
  const name = text(raw.name, 160)?.trim();
  const version = text(raw.version, 128);
  if (id === null || !ID_PATTERN.test(id) || !name || version === null) return null;
  if (!AGENT_VERSION.test(version)) return null;
  const distribution = raw.distribution;
  // 内置预设的升级只信带校验和的目标
  const binary = parseBinaryTargets(isRecord(distribution) ? distribution.binary : undefined, {
    requireChecksum: true,
  });
  return Object.keys(binary).length === 0 ? null : { id, name, version, binary };
}

/** npx 分发:包写成 `name@精确版本`、参数和环境变量合法才返回。 */
function parseNpx(
  npx: unknown,
): Pick<RegistryAgent, "package" | "packageVersion" | "args" | "env"> | null {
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
  return {
    package: match[1]!,
    packageVersion: match[2]!.replace(/^v/i, ""),
    args: args as string[],
    env,
  };
}

/**
 * 一条记录合法且 zulv 装得了才返回:有 npx 分发(优先),或有至少一个平台合法的预编译包(sha256 有就校验,没有只靠 https);
 * 其余(格式不对、只有 uvx、预编译包都不合法)都当没有。
 */
export function parseRegistryAgent(raw: unknown): RegistryAgent | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 128);
  const name = text(raw.name, 160)?.trim();
  const version = text(raw.version, 128);
  const description = text(raw.description, 1024) ?? "";
  if (id === null || !ID_PATTERN.test(id) || !name || version === null) return null;
  if (!AGENT_VERSION.test(version)) return null;
  const distribution = isRecord(raw.distribution) ? raw.distribution : {};
  const npx = parseNpx(distribution.npx);
  const binary = npx === null ? parseBinaryTargets(distribution.binary) : {};
  if (npx === null && Object.keys(binary).length === 0) return null;
  const authors = Array.isArray(raw.authors)
    ? raw.authors.filter((author): author is string => typeof author === "string").slice(0, 16)
    : [];
  const common = {
    id,
    name,
    version,
    description,
    authors,
    website: httpsUrl(raw.website),
    repository: httpsUrl(raw.repository),
  };
  return npx === null
    ? {
        ...common,
        distribution: "binary",
        package: id,
        packageVersion: version,
        args: [],
        env: {},
        binary,
      }
    : { ...common, distribution: "npx", ...npx };
}

/** 记录合法(有 id、名字、版本)就返回,装不装得了另看 `agent`。 */
export function parseRegistryListing(raw: unknown): RegistryListing | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 128);
  const name = text(raw.name, 160)?.trim();
  const version = text(raw.version, 128);
  if (id === null || !ID_PATTERN.test(id) || !name || version === null) return null;
  if (!AGENT_VERSION.test(version)) return null;
  const distribution = isRecord(raw.distribution) ? raw.distribution : {};
  const agent = parseRegistryAgent(raw);
  return {
    id,
    name,
    version,
    description: text(raw.description, 1024) ?? "",
    authors: Array.isArray(raw.authors)
      ? raw.authors.filter((author): author is string => typeof author === "string").slice(0, 16)
      : [],
    website: httpsUrl(raw.website),
    repository: httpsUrl(raw.repository),
    kinds: (["npx", "binary", "uvx"] as const).filter((kind) => isRecord(distribution[kind])),
    agent,
  };
}

/** 搜索排名,越小越靠前;不匹配返回 undefined(照 Dispatch 的 searchRank)。 */
export function searchRank(
  agent: Pick<RegistryAgent, "id" | "name" | "authors" | "description">,
  query: string,
): number | undefined {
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

export interface AcpRegistryOptions {
  /** 测试注入;默认全局 `fetch`。 */
  readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  /** 拉到的索引存一份在这里,离线时兜底。 */
  readonly cachePath?: string;
  readonly now?: () => number;
}

export interface AcpRegistry {
  /** `fresh` 总是重新拉取;否则复用 5 分钟内的。拉不到就用磁盘上的旧副本,都没有就抛错。 */
  agents(options?: { readonly fresh?: boolean }): Promise<ReadonlyArray<RegistryAgent>>;
  search(
    query: string,
    options?: { readonly limit?: number; readonly exclude?: ReadonlySet<string> },
  ): Promise<ReadonlyArray<RegistryAgent>>;
  /** 同 `search`,但索引里的每一条都算(含 zulv 暂时装不了的),`agent` 为 null 的就是装不了的。 */
  searchListings(
    query: string,
    options?: { readonly limit?: number; readonly exclude?: ReadonlySet<string> },
  ): Promise<ReadonlyArray<RegistryListing>>;
  find(id: string, options?: { readonly fresh?: boolean }): Promise<RegistryAgent | null>;
  /** 索引里带预编译二进制分发的条目(供内置预设手动升级);没有或无合法 binary 分发就是 null。 */
  findBinary(
    id: string,
    options?: { readonly fresh?: boolean },
  ): Promise<RegistryBinaryAgent | null>;
  /** 索引里某个条目的版本(不限分发方式,binary / uvx 的也有);没有这个条目就是 null。 */
  version(id: string, options?: { readonly fresh?: boolean }): Promise<string | null>;
}
interface RegistryIndex {
  readonly agents: ReadonlyArray<RegistryAgent>;
  readonly listings: ReadonlyArray<RegistryListing>;
  readonly binaries: ReadonlyMap<string, RegistryBinaryAgent>;
  /** 所有合法条目的 id → 版本,包括 zulv 不支持安装的 binary / uvx 分发。 */
  readonly versions: ReadonlyMap<string, string>;
}

export function createAcpRegistry(options: AcpRegistryOptions = {}): AcpRegistry {
  const { fetch: doFetch = (url, init) => fetch(url, init), cachePath, now = Date.now } = options;
  let cached: { readonly at: number; readonly index: RegistryIndex } | null = null;
  let inflight: Promise<RegistryIndex> | null = null;

  const decode = (json: string): RegistryIndex => {
    const parsed = JSON.parse(json) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.agents))
      throw new Error("The ACP Registry has an unexpected format.");
    const entries = parsed.agents.slice(0, MAX_AGENTS);
    const versions = new Map<string, string>();
    const binaries = new Map<string, RegistryBinaryAgent>();
    for (const raw of entries) {
      if (!isRecord(raw)) continue;
      const id = text(raw.id, 128);
      const version = text(raw.version, 128);
      if (id !== null && ID_PATTERN.test(id) && version !== null && AGENT_VERSION.test(version))
        versions.set(id, version);
      const binary = parseRegistryBinaryAgent(raw);
      if (binary !== null) binaries.set(binary.id, binary);
    }
    const agents = entries.flatMap((raw) => parseRegistryAgent(raw) ?? []);
    const listings = entries.flatMap((raw) => parseRegistryListing(raw) ?? []);
    return { agents, listings, binaries, versions };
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
    async searchListings(query, { limit = DEFAULT_SEARCH_LIMIT, exclude = new Set() } = {}) {
      const ranked = (await load(false)).listings.flatMap((listing) => {
        const rank = exclude.has(listing.id) ? undefined : searchRank(listing, query);
        return rank === undefined ? [] : [{ listing, rank }];
      });
      ranked.sort(
        (a, b) =>
          a.rank - b.rank ||
          compare(a.listing.name.toLowerCase(), b.listing.name.toLowerCase()) ||
          compare(a.listing.id, b.listing.id),
      );
      return ranked.slice(0, limit).map(({ listing }) => listing);
    },
    async find(id, { fresh = false } = {}) {
      return (await load(fresh)).agents.find((agent) => agent.id === id) ?? null;
    },
    async findBinary(id, { fresh = false } = {}) {
      return (await load(fresh)).binaries.get(id) ?? null;
    },
    async version(id, { fresh = false } = {}) {
      return (await load(fresh)).versions.get(id) ?? null;
    },
  };
}
