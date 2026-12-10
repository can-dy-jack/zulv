import type {
  AgentVersionEntry,
  AgentVersionList,
  AgentVersionSource,
  AgentVersionStatus,
} from "@zulv/contracts";
import type { AgentRegistry, LatestSource } from "./agents.ts";

/**
 * 各 Provider 当前版本(agent 自己报告的)和最新版本(npm 的 `latest` 标签,或 ACP Registry 里的条目)。
 * 只做检查:zulv 替用户装的版本是固定的,升级要改代码;用户自己装的,界面只提示有新版本。
 */
const DEFAULT_TTL_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const NPM_REGISTRY = "https://registry.npmjs.org";
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SEMVER =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

interface Parsed {
  readonly core: readonly [number, number, number];
  readonly pre: ReadonlyArray<string>;
}

function parse(version: string): Parsed | null {
  const match = SEMVER.exec(version.trim());
  if (match === null) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split("."),
  };
}

const NUMERIC = /^\d+$/;

/** 按 semver 比较:a 比 b 旧返回负数,新返回正数,相同返回 0;有一边不是 semver 就是 null。 */
export function compareVersions(a: string, b: string): number | null {
  const left = parse(a);
  const right = parse(b);
  if (left === null || right === null) return null;
  for (let i = 0; i < 3; i += 1) {
    const diff = left.core[i]! - right.core[i]!;
    if (diff !== 0) return diff;
  }
  // 有预发布标记的比正式版旧
  if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length;
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const x = left.pre[i];
    const y = right.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = NUMERIC.test(x);
    const yNumeric = NUMERIC.test(y);
    if (xNumeric && yNumeric) return Number(x) - Number(y);
    if (xNumeric) return -1;
    if (yNumeric) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export interface AgentVersionsOptions {
  readonly agents: AgentRegistry;
  /** 测试注入;默认全局 `fetch`。 */
  readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

export interface AgentVersions {
  /**
   * `refresh` 为真:重新握手读当前版本(会 spawn 进程)、重新查最新版本。
   * 否则只给没检查过的 agent 握手一次,最新版本用 `ttlMs` 内查到的。
   */
  list(options?: { readonly refresh?: boolean }): Promise<AgentVersionList>;
}

const sourceKey = (source: LatestSource): string =>
  "npm" in source ? `npm:${source.npm}` : `registry:${source.registry}`;
const sourceKind = (source: LatestSource): AgentVersionSource =>
  "npm" in source ? "npm" : "registry";
const errorText = (error: unknown): string =>
  ((error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "").slice(0, 300);

export function createAgentVersions({
  agents,
  fetch: doFetch = (url, init) => fetch(url, init),
  ttlMs = DEFAULT_TTL_MS,
  now = Date.now,
}: AgentVersionsOptions): AgentVersions {
  const cache = new Map<string, { readonly at: number; readonly version: string }>();
  const inflight = new Map<string, Promise<string>>();

  async function npmLatest(name: string): Promise<string> {
    if (!NPM_PACKAGE.test(name)) throw new Error(`Invalid npm package name: ${name}`);
    const response = await doFetch(`${NPM_REGISTRY}/${name.replace("/", "%2F")}/latest`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}.`);
    const body = await response.text();
    if (body.length > MAX_RESPONSE_BYTES)
      throw new Error(`The npm response for ${name} is too large.`);
    const version = (JSON.parse(body) as { version?: unknown }).version;
    if (typeof version !== "string" || version === "")
      throw new Error(`npm has no latest version for ${name}.`);
    return version;
  }

  async function registryLatest(id: string, fresh: boolean): Promise<string> {
    const version = await agents.registryVersion(id, { fresh });
    if (version === null) throw new Error(`The ACP Registry has no entry ${id}.`);
    return version;
  }

  /** 同一个来源(例如两个实例基于同一个预设)只查一次。 */
  function latestOf(source: LatestSource, refresh: boolean): Promise<string> {
    const key = sourceKey(source);
    const cached = cache.get(key);
    if (!refresh && cached !== undefined && now() - cached.at < ttlMs)
      return Promise.resolve(cached.version);
    let task = inflight.get(key);
    if (task === undefined) {
      task = ("npm" in source ? npmLatest(source.npm) : registryLatest(source.registry, refresh))
        .then((version) => {
          cache.set(key, { at: now(), version });
          return version;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, task);
    }
    return task;
  }

  const statusOf = (current: string | null, latest: string | null): AgentVersionStatus => {
    if (current === null || latest === null) return "unknown";
    const order = compareVersions(current, latest);
    if (order === null) return "unknown";
    return order < 0 ? "outdated" : "latest";
  };

  return {
    async list({ refresh = false } = {}) {
      const targets = agents.versionTargets();
      const before = new Map(agents.list().agents.map((info) => [info.id, info]));
      // 没检查过的(checkedAt 为 null)现在就握手一次;refresh 时全部重来。refresh 自己会跳过关着、没装的
      await Promise.all(
        targets
          .filter(({ agentId }) => refresh || before.get(agentId)?.checkedAt === null)
          .map(({ agentId }) => agents.refresh(agentId).catch(() => undefined)),
      );
      const infos = new Map(agents.list().agents.map((info) => [info.id, info]));
      const versions = await Promise.all(
        targets.map(async ({ agentId, latest: source }): Promise<AgentVersionEntry> => {
          const current = infos.get(agentId)?.version ?? null;
          if (source === null) return { agentId, current, latest: null, status: "unknown" };
          try {
            const latest = await latestOf(source, refresh);
            return {
              agentId,
              current,
              latest,
              status: statusOf(current, latest),
              source: sourceKind(source),
            };
          } catch (error) {
            return {
              agentId,
              current,
              latest: null,
              status: "unknown",
              source: sourceKind(source),
              message: errorText(error),
            };
          }
        }),
      );
      return { versions, checkedAt: now() };
    },
  };
}
