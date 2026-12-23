import type {
  AgentVersionAdapter,
  AgentVersionEntry,
  AgentVersionList,
  AgentVersionSource,
  AgentVersionStatus,
} from "@zulv/contracts";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { launchSpec } from "@zulv/provider-core/server/launch";
import type { AgentRegistry, LatestResolver, LatestSource } from "./agents.ts";
/**
 * 各 Provider 当前版本(agent 自己报告的)和最新版本(npm 的 `latest` 标签,或 ACP Registry 里的条目)。
 * 由 zulv 管理的 Provider 可以通过 `upgradeAgent` 手动升级到最新版本;用户自己装的,界面只提示有新版本。
 *
 * 规则:
 * - 只查开着、装了、读得到当前版本的 Provider(其余没有可比的东西,也不该白发请求);
 * - npm 的最新版本交给 `npm view` 去问,这样用户的镜像、代理、scope registry 和认证都生效;服务端没有 npm 才直连;
 * - 来源要和已装的是同一条版本线(见 `LatestResolver`);
 * - 查到的缓存 1 小时,没查到的只缓存 1 分钟,同一个来源并发只查一次。
 */
const DEFAULT_TTL_MS = 60 * 60_000;
const DEFAULT_FAILURE_TTL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const NPM_TIMEOUT_MS = 20_000;
const NPM_MAX_BUFFER = 256 * 1024;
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

const EMBEDDED_SEMVER =
  /(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(?![\w.])/;
const MARKETING_WITH_BUILD = /^v?\d+\.\d+\.\d+\s+\(v?(\d+\.\d+)\)$/;
/**
 * agent 报告的版本不一定是干净的 semver(`opencode v2.4.4`、`grok 1.0.104 (c886b89)`):
 * 本身合法就原样用,否则取里面第一个 semver;一个都没有就保持原样(之后比较时算"没法比较")。
 * 例外:Junie 报 `26.12.1 (4289.3)`(发行版本 + 括号里的构建号),而 ACP Registry 发布的是构建号(`4289.3.0`),
 * 两条版本线差几个数量级,所以这种形态取括号里的构建号,补成 `4289.3.0`。
 */
export function normalizeVersion(raw: string | null): string | null {
  if (raw === null) return null;
  const text = raw.trim();
  if (text === "") return null;
  if (parse(text) !== null) return text;
  const build = MARKETING_WITH_BUILD.exec(text)?.[1];
  if (build !== undefined) return `${build}.0`;
  return EMBEDDED_SEMVER.exec(text)?.[1] ?? text;
}
/** 版本被换算成构建号来比较时,界面要显示的原样写法(`26.12.1 (4289.3)`);不需要换算的是 undefined。 */
export function buildLabel(raw: string | null | undefined): string | undefined {
  const text = raw?.trim();
  return text !== undefined && MARKETING_WITH_BUILD.test(text) ? text : undefined;
}
/** 没有 npm 可用(不在 PATH 里)时抛这个,调用方退回直连 registry;npm 跑了但失败不算,不能绕开用户的配置。 */
export class NpmUnavailableError extends Error {}
/** 跑一次 `npm <args>`,返回 stdout。 */
export type NpmRunner = (
  args: ReadonlyArray<string>,
  options: { signal: AbortSignal },
) => Promise<string>;
const npmErrorText = (stderr: string, fallback: string): string => {
  const lines = stderr
    .split("\n")
    .map((line) => line.replace(/^npm (?:error|ERR!)\s*/i, "").trim())
    .filter((line) => line !== "");
  // 优先带错误码的那行(404、ETIMEDOUT……),其次第一行
  return (lines.find((line) => /^(?:code\s+)?E[A-Z0-9]+/.test(line)) ?? lines[0] ?? fallback).slice(
    0,
    300,
  );
};
/** 查某个 npm 包的 `latest` 版本:先问 `npm view`(用户的 registry、代理、认证都生效),服务端没有 npm 才直连公共 registry。 */
export async function resolveNpmLatest(
  name: string,
  options: {
    readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
    readonly npm?: NpmRunner | null;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Promise<string> {
  if (!NPM_PACKAGE.test(name)) throw new Error(`Invalid npm package name: ${name}`);
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const npm =
    options.npm === undefined
      ? (args: ReadonlyArray<string>, init: { signal: AbortSignal }) =>
          runNpmWithEnv(args, init, options.env ?? process.env)
      : options.npm;
  if (npm !== null) {
    try {
      const stdout = await npm(["view", `${name}@latest`, "version", "--json"], {
        signal: AbortSignal.timeout(NPM_TIMEOUT_MS),
      });
      return npmViewVersion(stdout, name);
    } catch (error) {
      if (!(error instanceof NpmUnavailableError)) throw error;
    }
  }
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

const runNpmWithEnv = (
  args: ReadonlyArray<string>,
  { signal }: { signal: AbortSignal },
  env: NodeJS.ProcessEnv,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const npm = launchSpec("npm", args, { env });
    execFile(
      npm.command,
      [...npm.args],
      {
        ...(npm.shell === true ? { shell: true } : {}),
        // 不在项目目录里跑,免得读到项目自己的 .npmrc
        cwd: tmpdir(),
        signal,
        maxBuffer: NPM_MAX_BUFFER,
        windowsHide: true,
        env: { ...env, npm_config_update_notifier: "false", npm_config_fund: "false" },
      },
      (error, stdout, stderr) => {
        if (error === null) return resolve(stdout);
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return reject(new NpmUnavailableError());
        reject(new Error(npmErrorText(stderr, error.message)));
      },
    );
  });

const runNpm: NpmRunner = (args, init) => runNpmWithEnv(args, init, process.env);
export interface AgentVersionsOptions {
  readonly agents: AgentRegistry;
  /** 测试注入;默认全局 `fetch`。 */
  readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  /** 测试注入;默认跑服务端 PATH 里的 `npm`。`null` 表示不用 npm,直接连 registry。 */
  readonly npm?: NpmRunner | null;
  /** 查到的最新版本缓存多久。 */
  readonly ttlMs?: number;
  /** 查询失败缓存多久(免得断网时每次打开都要等超时)。 */
  readonly failureTtlMs?: number;
  readonly now?: () => number;
}

export interface AgentVersions {
  /**
   * `refresh` 为真:重新握手读当前版本(会 spawn 进程)、重新查最新版本(不看缓存)。
   * 否则只给没检查过的 agent 握手一次,最新版本用缓存里的(查到的 `ttlMs`,没查到的 `failureTtlMs`)。
   */
  list(options?: { readonly refresh?: boolean }): Promise<AgentVersionList>;
}

const sourceKey = (source: LatestSource): string =>
  "npm" in source ? `npm:${source.npm}` : `registry:${source.registry}`;
const sourceKind = (source: LatestSource): AgentVersionSource =>
  "npm" in source ? "npm" : "registry";
const errorText = (error: unknown): string =>
  ((error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "").slice(0, 300);

type Cached =
  | { readonly at: number; readonly version: string }
  | { readonly at: number; readonly error: string };
const npmViewVersion = (stdout: string, name: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error(`npm returned something unreadable for ${name}.`);
  }
  const version = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
  if (typeof version !== "string" || version.trim() === "")
    throw new Error(`npm has no latest version for ${name}.`);
  return version.trim();
};
export function createAgentVersions({
  agents,
  fetch: doFetch = (url, init) => fetch(url, init),
  npm = runNpm,
  ttlMs = DEFAULT_TTL_MS,
  failureTtlMs = DEFAULT_FAILURE_TTL_MS,
  now = Date.now,
}: AgentVersionsOptions): AgentVersions {
  const cache = new Map<string, Cached>();
  const inflight = new Map<string, Promise<string>>();
  const npmLatest = (name: string): Promise<string> =>
    resolveNpmLatest(name, { fetch: doFetch, npm });
  async function registryLatest(id: string, fresh: boolean): Promise<string> {
    const version = await agents.registryVersion(id, { fresh });
    if (version === null) throw new Error(`The ACP Registry has no entry ${id}.`);
    return version;
  }
  /** 同一个来源(例如两个实例基于同一个预设)只查一次;查到的和没查到的都缓存,时长不同。 */
  function latestOf(source: LatestSource, refresh: boolean): Promise<string> {
    const key = sourceKey(source);
    const cached = cache.get(key);
    if (!refresh && cached !== undefined) {
      const fresh = now() - cached.at < ("version" in cached ? ttlMs : failureTtlMs);
      if (fresh)
        return "version" in cached
          ? Promise.resolve(cached.version)
          : Promise.reject(new Error(cached.error));
    }
    let task = inflight.get(key);
    if (task === undefined) {
      task = ("npm" in source ? npmLatest(source.npm) : registryLatest(source.registry, refresh))
        .then(
          (version) => {
            cache.set(key, { at: now(), version });
            return version;
          },
          (error: unknown) => {
            cache.set(key, { at: now(), error: errorText(error) });
            throw error;
          },
        )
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
  const sourceOf = (
    latest: LatestSource | LatestResolver | null,
    current: string | null,
  ): LatestSource | null => (typeof latest === "function" ? latest(current) : latest);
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
        targets.map(
          async ({ agentId, latest, underlying, adapterPackage }): Promise<AgentVersionEntry> => {
            const info = infos.get(agentId);
            const installed = info?.installed !== false;
            // 关着的、没装的:没有可比的东西,不查最新版本
            const runnable = info !== undefined && info.enabled && info.installed;
            // agent 握手报的版本;走适配器的(claude-agent-acp、codex-acp)报的是适配器自己的,不是背后程序的
            const reported = installed ? normalizeVersion(info?.version ?? null) : null;
            // 适配器背后有自己的程序:比的是它。读不出来就是没有当前版本,不能拿适配器的版本去比
            const current =
              underlying === true
                ? installed
                  ? normalizeVersion(await agents.underlyingVersion(agentId).catch(() => null))
                  : null
                : reported;
            const source = sourceOf(latest, current);
            const label = underlying === true || !installed ? undefined : buildLabel(info?.version);
            const base = {
              agentId,
              current,
              ...(label === undefined ? {} : { currentLabel: label }),
              ...(source === null ? {} : { source: sourceKind(source) }),
            };
            const checkAgent = async (): Promise<
              Pick<AgentVersionEntry, "latest" | "status" | "message">
            > => {
              if (source === null || !runnable || current === null)
                return { latest: null, status: "unknown" };
              try {
                const found = normalizeVersion(await latestOf(source, refresh));
                return { latest: found, status: statusOf(current, found) };
              } catch (error) {
                return { latest: null, status: "unknown", message: errorText(error) };
              }
            };
            // 适配器是单独发布的包,有自己的最新版本;它没法查不影响 agent 本体的结论
            const checkAdapter = async (): Promise<AgentVersionAdapter | undefined> => {
              if (underlying !== true || adapterPackage === undefined) return undefined;
              const head = { package: adapterPackage, current: reported };
              if (!runnable || reported === null)
                return { ...head, latest: null, status: "unknown" };
              try {
                const found = normalizeVersion(await latestOf({ npm: adapterPackage }, refresh));
                return { ...head, latest: found, status: statusOf(reported, found) };
              } catch (error) {
                return { ...head, latest: null, status: "unknown", message: errorText(error) };
              }
            };
            const [checked, adapter] = await Promise.all([checkAgent(), checkAdapter()]);
            // 任何一个有新版本就算有更新:适配器要升级时,agent 本体的版本不一定变
            const status =
              adapter?.status === "outdated" && checked.status !== "outdated"
                ? "outdated"
                : checked.status;
            return {
              ...base,
              ...checked,
              status,
              ...(adapter === undefined ? {} : { adapter }),
            };
          },
        ),
      );
      return { versions, checkedAt: now() };
    },
  };
}
