import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Kilo(kilo CLI,opencode 的 fork)的额度在它自己的云端,走只读的 tRPC over GET,不碰会话、不 spawn 进程:
// - `GET {base}/api/trpc/codingPlans.listSubscriptions` —— 套餐订阅列表
//   (`[{ id, planId, planName, providerName, providerId, canQueryUsage, status, cancelAtPeriodEnd }]`);
// - `GET {base}/api/trpc/codingPlans.getUsage?input={"subscriptionId":…}` —— 该订阅的额度窗口
//   (`subscription.windows: [{ id, remainingPercent, resetsAt, period: { unit, value } }]`);
// - `GET {base}/api/trpc/kiloPass.getState?batch=1&input={"0":null}` —— Kilo Pass 月度 credits
//   (`subscription.{currentPeriodBaseCreditsUsd, currentPeriodUsageUsd, currentPeriodBonusCreditsUsd, nextBillingAt, status}`)。
// 响应是 superjson 信封 `{ result: { data: { json: … } } }`(batch 是数组、error 在 `error` 字段)。
// base 默认 `https://api.kilo.ai`,可用 `KILO_API_URL` 覆盖。
// 凭据(Bearer token)三处来:`KILO_AUTH_CONTENT` 环境变量(JSON)、
// `$XDG_DATA_HOME/kilo/auth.json` 的 `"kilo"` 键(VS Code 扩展登录写这里,type 为 oauth/api),
// `$XDG_DATA_HOME/kilo/kilo.db` 的 `account` 表(`kilo auth login` 写这里;`KILO_DB` 可改文件名)。
// access token 过期用 `POST {server}/auth/device/token`(grant_type=refresh_token, client_id=opencode-cli) 刷新。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64 * 1024;
const DEFAULT_API_BASE = "https://api.kilo.ai";
const ENV_API_URL = "KILO_API_URL";
const ENV_AUTH_CONTENT = "KILO_AUTH_CONTENT";
const ENV_DB = "KILO_DB";
const ENV_XDG_DATA = "XDG_DATA_HOME";
const CLIENT_ID = "opencode-cli";
const USAGE_URL = "https://app.kilo.ai/usage";
/** Kilo Pass 还能用的订阅状态(官方 parseKiloPassState 的口径)。 */
const LIVE_PASS_STATUSES = new Set(["active", "past_due", "trialing"]);
/** 还算在生效期内的 coding plan 订阅状态。 */
const LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "past_due"]);
/** 一个账号同时查几个订阅的用量(防御性上限)。 */
const MAX_USAGE_QUERIES = 5;

type Env = Readonly<Record<string, string | undefined>>;

function baseNameLower(filePath: string): string {
  return filePath.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "string" && value.trim() !== "") value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

function parseIsoEpochSeconds(value: unknown): number | null {
  const text = asString(value);
  if (text === null) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/** npx / node / bun 启动器把 kilo 的包当参数传(registry 也有 npx 分发 `@kilocode/cli`)。 */
function launchesKiloPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  if (normalized === "kilo" || normalized.startsWith("kilo@")) return true;
  return normalized.includes("@kilocode/cli") || normalized.includes("@kilocode/kilo");
}

export function isKiloTarget(target: QuotaProbeTarget): boolean {
  const provider = target.provider.toLowerCase();
  if (provider === "kilo" || provider.startsWith("kilo-") || provider.endsWith("-kilo"))
    return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (name === "kilo" || name === "kilo.exe" || name === "kilo.cmd" || name === "kilo.js")
    return true;
  if (
    name === "npx" ||
    name === "npx.cmd" ||
    name === "node" ||
    name === "node.exe" ||
    name === "bun" ||
    name === "bun.exe" ||
    name === "bunx"
  ) {
    return rest.some(launchesKiloPackage);
  }
  return false;
}

/** 展开 `${VAR}` / `${VAR:-默认值}` 和开头的 `~`(与 deepseek 探针的 `expandPath` 同一规则)。 */
function expandPath(path: string, env: Env, home: string): string {
  const expanded = path.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (
      _match,
      braced: string | undefined,
      fallback: string | undefined,
      bare: string | undefined,
    ) => {
      const value = env[(braced ?? bare) as string];
      if (value !== undefined && value !== "") return value;
      return fallback ?? "";
    },
  );
  if (!expanded.startsWith("~")) return expanded;
  const rest = expanded.slice(1).replace(/^[\\/]+/, "");
  return rest === "" ? home : join(home, rest);
}

/** kilo 的数据目录:`$XDG_DATA_HOME/kilo`,没设时 `~/.local/share/kilo`(与 kilo 的 xdg-basedir 一致)。 */
export function kiloDataDir(env: Env, home = homedir()): string {
  const xdg = env[ENV_XDG_DATA];
  const base =
    xdg !== undefined && xdg.trim() !== ""
      ? expandPath(xdg, env, home)
      : join(home, ".local", "share");
  return join(base, "kilo");
}

export interface KiloCredential {
  /** Bearer token:oauth 的 access token,或 api/wellknown 的 key。 */
  readonly token: string;
  readonly refresh: string | null;
  /** 毫秒 epoch;不知道是 null。 */
  readonly expiresAtMs: number | null;
  /** 登录时的 server URL(刷新 token 用);没有是 null。 */
  readonly server: string | null;
  readonly email: string | null;
}

/** auth.json / KILO_AUTH_CONTENT 里 `"kilo"` 键的三种形态(oauth / api / wellknown)。 */
function credentialFromAuthEntry(entry: unknown): KiloCredential | null {
  if (!isRecord(entry)) return null;
  const type = asString(entry["type"]);
  if (type === "oauth") {
    const token = asString(entry["access"]);
    if (token === null) return null;
    return {
      token,
      refresh: asString(entry["refresh"]),
      expiresAtMs: asNumber(entry["expires"]),
      server: asString(entry["baseURL"]) ?? asString(entry["enterpriseUrl"]),
      email: null,
    };
  }
  if (type === "api") {
    const key = asString(entry["key"]);
    if (key === null) return null;
    return { token: key, refresh: null, expiresAtMs: null, server: null, email: null };
  }
  if (type === "wellknown") {
    const token = asString(entry["token"]) ?? asString(entry["key"]);
    if (token === null) return null;
    return { token, refresh: null, expiresAtMs: null, server: null, email: null };
  }
  return null;
}

function readAuthJson(file: string): KiloCredential | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return null;
    return credentialFromAuthEntry(parsed["kilo"]);
  } catch {
    return null;
  }
}

/** 从 kilo.db(sqlite)读活跃账号的 token(`kilo auth login` 写这里)。读不到是 null。 */
function readAccountDb(file: string): KiloCredential | null {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const rowOf = (sql: string): Record<string, unknown> | null => {
      try {
        const row = db.prepare(sql).get() as Record<string, unknown> | undefined;
        return row === undefined ? null : row;
      } catch {
        return null;
      }
    };
    let account = rowOf(
      "SELECT a.email, a.url, a.access_token, a.refresh_token, a.token_expiry FROM account_state s JOIN account a ON a.id = s.active_account_id LIMIT 1",
    );
    if (account === null) {
      account =
        rowOf(
          "SELECT email, url, access_token, refresh_token, token_expiry FROM control_account WHERE active = 1 LIMIT 1",
        ) ??
        rowOf("SELECT email, url, access_token, refresh_token, token_expiry FROM account LIMIT 1");
    }
    if (account === null) return null;
    const token = asString(account["access_token"]);
    if (token === null) return null;
    return {
      token,
      refresh: asString(account["refresh_token"]),
      expiresAtMs: asNumber(account["token_expiry"]),
      server: asString(account["url"]),
      email: asString(account["email"]),
    };
  } finally {
    db.close();
  }
}

/**
 * 找 kilo 的凭据:先 `KILO_AUTH_CONTENT` 环境变量,再 auth.json,最后 kilo.db。
 * 实例环境变量(target.env)合并在 process.env 之上。
 */
export function kiloCredential(env: Env, home = homedir()): KiloCredential | null {
  const fromEnv = env[ENV_AUTH_CONTENT];
  if (fromEnv !== undefined && fromEnv.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(fromEnv);
      if (isRecord(parsed)) {
        const cred = credentialFromAuthEntry(parsed["kilo"]);
        if (cred !== null) return cred;
      }
    } catch {
      // 忽略坏 JSON,继续读文件
    }
  }
  const dir = kiloDataDir(env, home);
  const fromFile = readAuthJson(join(dir, "auth.json"));
  if (fromFile !== null) return fromFile;
  const dbFile =
    env[ENV_DB] !== undefined && env[ENV_DB].trim() !== ""
      ? expandPath(env[ENV_DB], env, home)
      : join(dir, "kilo.db");
  return readAccountDb(dbFile);
}

/** tRPC over GET 的 URL;`input` 是 URL 编码后的 JSON。 */
export function trpcUrl(base: string, procedure: string, input?: unknown): string {
  const root = base.replace(/\/+$/, "");
  if (procedure === "kiloPass.getState") {
    const params = new URLSearchParams({ batch: "1", input: JSON.stringify({ "0": null }) });
    return `${root}/api/trpc/${procedure}?${params.toString()}`;
  }
  if (input === undefined) return `${root}/api/trpc/${procedure}`;
  const params = new URLSearchParams({ input: JSON.stringify(input) });
  return `${root}/api/trpc/${procedure}?${params.toString()}`;
}

/** superjson 信封解包:成功返回 data(里面的 json 字段),失败返回 null。 */
function unwrapResult(payload: unknown): unknown {
  if (Array.isArray(payload)) {
    // batch 响应(如 kiloPass.getState):取第一个元素
    return payload.length > 0 ? unwrapResult(payload[0]) : null;
  }
  if (!isRecord(payload)) return null;
  if (payload["error"] !== undefined && payload["error"] !== null) return null;
  const result = payload["result"];
  if (!isRecord(result)) return null;
  const data = result["data"];
  if (isRecord(data) && "json" in data) return data["json"];
  return data ?? null;
}

interface RawSubscription {
  readonly id: string;
  readonly planName: string;
  readonly canQueryUsage: boolean;
  readonly status: string;
}

/** `codingPlans.listSubscriptions` 的响应 → 活跃且可查用量的订阅。 */
export function parseSubscriptions(payload: unknown): RawSubscription[] {
  const list = unwrapResult(payload);
  if (!Array.isArray(list)) return [];
  const out: RawSubscription[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = asString(item["id"]);
    if (id === null) continue;
    const status = asString(item["status"]) ?? "";
    if (!LIVE_SUBSCRIPTION_STATUSES.has(status)) continue;
    out.push({
      id,
      planName: asString(item["planName"]) ?? "",
      canQueryUsage: item["canQueryUsage"] === true,
      status,
    });
  }
  return out;
}

/** `period: { unit, value }` 换算成分钟;month 按 30 天算(与 kimi 的月窗口一致)。 */
export function periodMinsOf(period: unknown): number | null {
  if (!isRecord(period)) return null;
  const unit = asString(period["unit"]);
  const value = asNumber(period["value"]);
  if (value === null || value <= 0) return null;
  switch (unit) {
    case "hour":
      return value * 60;
    case "day":
      return value * 1440;
    case "week":
      return value * 10_080;
    case "month":
      return value * 43_200;
    default:
      return null;
  }
}

/** `codingPlans.getUsage` 里一个 window → zulv 的额度窗口。 */
export function quotaWindowOf(raw: unknown): QuotaWindow | null {
  if (!isRecord(raw)) return null;
  const remaining = asNumber(raw["remainingPercent"]);
  if (remaining === null) return null;
  const usedPercent = clampPercent(100 - remaining);
  return {
    usedPercent,
    windowDurationMins: periodMinsOf(raw["period"]),
    resetsAt: parseIsoEpochSeconds(raw["resetsAt"]),
    ...(remaining <= 0 ? { limited: true } : {}),
  };
}

/** `codingPlans.getUsage` 的响应 → 窗口列表。 */
export function parseUsageWindows(payload: unknown): QuotaWindow[] {
  const data = unwrapResult(payload);
  const subscription =
    isRecord(data) && isRecord(data["subscription"]) ? data["subscription"] : null;
  const windows =
    subscription !== null && Array.isArray(subscription["windows"]) ? subscription["windows"] : [];
  const out: QuotaWindow[] = [];
  for (const item of windows) {
    const window = quotaWindowOf(item);
    if (window !== null) out.push(window);
  }
  return out;
}

export interface KiloPassState {
  readonly baseCreditsUsd: number;
  readonly usageCreditsUsd: number;
  readonly bonusCreditsUsd: number;
  readonly nextBillingAt: number | null;
}

/** `kiloPass.getState` 的响应 → 还在生效期内的 Kilo Pass;不在(已取消/不存在)是 null。 */
export function parseKiloPass(payload: unknown): KiloPassState | null {
  const data = unwrapResult(payload);
  const subscription =
    isRecord(data) && isRecord(data["subscription"]) ? data["subscription"] : null;
  if (subscription === null) return null;
  const base = asNumber(subscription["currentPeriodBaseCreditsUsd"]);
  const usage = asNumber(subscription["currentPeriodUsageUsd"]);
  if (base === null || usage === null) return null;
  const status = asString(subscription["status"]) ?? "";
  if (!LIVE_PASS_STATUSES.has(status)) return null;
  return {
    baseCreditsUsd: base,
    usageCreditsUsd: usage,
    bonusCreditsUsd: asNumber(subscription["currentPeriodBonusCreditsUsd"]) ?? 0,
    nextBillingAt: parseIsoEpochSeconds(
      subscription["nextBillingAt"] ?? subscription["nextRenewalAt"],
    ),
  };
}

export interface KiloQuotaData {
  /** 活跃订阅的 planName(展示用);没有订阅是 null。 */
  readonly planName: string | null;
  /** 各订阅的窗口(已按订阅顺序合并);没有是空数组。 */
  readonly windows: ReadonlyArray<QuotaWindow>;
  /** Kilo Pass 月度 credits;没有是 null。 */
  readonly kiloPass: KiloPassState | null;
}

/** 合成额度快照:有订阅窗口是订阅套餐,只有 Kilo Pass 画成月度美元窗口,都没有是 API Key 按量。 */
export function parseKiloQuota(
  agentId: string,
  provider: string,
  data: KiloQuotaData,
  checkedAt: number,
  email?: string | null,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  const pass = data.kiloPass;
  const passLimit = pass === null ? 0 : pass.baseCreditsUsd + pass.bonusCreditsUsd;
  const passCredits: QuotaCredits | null =
    pass === null
      ? null
      : (() => {
          const balance = Math.max(0, passLimit - pass.usageCreditsUsd);
          return {
            hasCredits: balance > 0,
            unlimited: false,
            balance: `$${balance.toFixed(2)}`,
            kind: "money",
          };
        })();

  let primary: QuotaWindow | null = data.windows[0] ?? null;
  let secondary: QuotaWindow | null = data.windows[1] ?? null;
  const extra = data.windows.slice(2);
  // 没有订阅窗口但有 Kilo Pass:把月度 credits 画成一个美元窗口做主窗口
  if (primary === null && pass !== null) {
    const usedPercent =
      passLimit > 0
        ? clampPercent((pass.usageCreditsUsd / passLimit) * 100)
        : pass.usageCreditsUsd > 0
          ? 100
          : 0;
    primary = {
      usedPercent,
      windowDurationMins: 43_200,
      resetsAt: pass.nextBillingAt,
      used: pass.usageCreditsUsd,
      limit: passLimit,
      unit: "usd",
      ...(usedPercent >= 100 ? { limited: true } : {}),
    };
  }

  const hasPlan = data.windows.length > 0 || pass !== null;
  return {
    ...base,
    status: "ok",
    accountType: hasPlan ? "subscription" : "apiKey",
    ...(data.planName !== null && data.planName !== "" ? { planType: data.planName } : {}),
    ...(email !== undefined && email !== null ? { email } : {}),
    primary,
    secondary,
    ...(extra.length > 0 ? { extra } : {}),
    ...(passCredits === null ? {} : { credits: passCredits }),
    workspace: { name: null, url: USAGE_URL },
  };
}

function errorSnapshot(
  target: QuotaProbeTarget,
  status: "error" | "unauthenticated" | "unsupported",
  message: string,
): AgentQuotaSnapshot {
  return {
    agentId: target.agentId,
    provider: target.provider,
    status,
    accountType: "unknown",
    checkedAt: Date.now(),
    message,
  };
}

const NOT_SIGNED_IN =
  "No Kilo credentials on the server. Run `kilo auth login`, or set KILO_AUTH_CONTENT / an api entry in ~/.local/share/kilo/auth.json.";

interface ApiReply {
  readonly status: number;
  readonly body: unknown;
}

async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  method: "GET" | "POST" = "GET",
  body?: unknown,
): Promise<ApiReply> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const text = (await response.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed };
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new Error(
      timedOut
        ? `Kilo request timed out after ${timeoutMs}ms.`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** 过期 access token 用 refresh_token 换新的;换不成返回 null。 */
async function refreshKiloToken(
  fetchImpl: typeof fetch,
  server: string,
  refresh: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<{ token: string; expiresAtMs: number | null } | null> {
  try {
    const reply = await requestJson(
      fetchImpl,
      `${server.replace(/\/+$/, "")}/auth/device/token`,
      refresh,
      timeoutMs,
      signal,
      "POST",
      { grant_type: "refresh_token", refresh_token: refresh, client_id: CLIENT_ID },
    );
    if (reply.status < 200 || reply.status >= 300) return null;
    const body = reply.body;
    if (!isRecord(body)) return null;
    const token = asString(body["access_token"]);
    if (token === null) return null;
    const expiresIn = asNumber(body["expires_in"]);
    return {
      token,
      expiresAtMs: expiresIn === null ? null : Date.now() + expiresIn * 1000,
    };
  } catch {
    return null;
  }
}

export interface CreateKiloQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 读凭据用的主目录(测试用);默认 `os.homedir()`。 */
  readonly home?: string | undefined;
}

export function createKiloQuotaProbe(options?: CreateKiloQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const home = options?.home ?? homedir();

  return {
    id: "kilo",
    matches: isKiloTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      if (signal?.aborted === true) return errorSnapshot(target, "error", "Quota probe aborted.");
      const env = { ...process.env, ...target.env };
      const cred = kiloCredential(env, home);
      if (cred === null) return errorSnapshot(target, "unauthenticated", NOT_SIGNED_IN);

      const base = (env[ENV_API_URL] ?? "").trim() || DEFAULT_API_BASE;
      let token = cred.token;
      // access token 过期就先刷新一次
      if (cred.expiresAtMs !== null && cred.expiresAtMs <= Date.now() && cred.refresh !== null) {
        const server = cred.server ?? base;
        const refreshed = await refreshKiloToken(
          fetchImpl,
          server,
          cred.refresh,
          timeoutMs,
          signal,
        );
        if (refreshed === null) {
          return errorSnapshot(
            target,
            "unauthenticated",
            "Kilo rejected the stored credentials. Run `kilo auth login` again.",
          );
        }
        token = refreshed.token;
      }

      let subsReply: ApiReply | null = null;
      let passReply: ApiReply | null = null;
      try {
        subsReply = await requestJson(
          fetchImpl,
          trpcUrl(base, "codingPlans.listSubscriptions"),
          token,
          timeoutMs,
          signal,
        );
        passReply = await requestJson(
          fetchImpl,
          trpcUrl(base, "kiloPass.getState"),
          token,
          timeoutMs,
          signal,
        );
      } catch (error) {
        return errorSnapshot(
          target,
          "error",
          error instanceof Error ? error.message : String(error),
        );
      }
      if (
        subsReply.status === 401 ||
        subsReply.status === 403 ||
        passReply.status === 401 ||
        passReply.status === 403
      ) {
        return errorSnapshot(
          target,
          "unauthenticated",
          "Kilo rejected the stored credentials. Run `kilo auth login` again.",
        );
      }

      const subscriptions =
        subsReply.status >= 200 && subsReply.status < 300 ? parseSubscriptions(subsReply.body) : [];
      const queryable = subscriptions
        .filter((sub) => sub.canQueryUsage)
        .slice(0, MAX_USAGE_QUERIES);

      const windows: QuotaWindow[] = [];
      let planName: string | null = null;
      for (const sub of queryable) {
        let usageReply: ApiReply | null = null;
        try {
          usageReply = await requestJson(
            fetchImpl,
            trpcUrl(base, "codingPlans.getUsage", { subscriptionId: sub.id }),
            token,
            timeoutMs,
            signal,
          );
        } catch (error) {
          return errorSnapshot(
            target,
            "error",
            error instanceof Error ? error.message : String(error),
          );
        }
        if (usageReply.status < 200 || usageReply.status >= 300) continue;
        if (planName === null && sub.planName !== "") planName = sub.planName;
        windows.push(...parseUsageWindows(usageReply.body));
      }
      if (planName === null && subscriptions.length > 0) {
        planName = subscriptions[0]?.planName || null;
      }

      const kiloPass =
        passReply.status >= 200 && passReply.status < 300 ? parseKiloPass(passReply.body) : null;

      return parseKiloQuota(
        target.agentId,
        target.provider,
        { planName, windows, kiloPass },
        Date.now(),
        cred.email,
      );
    },
  };
}

export const kiloQuotaProbe: QuotaProbe = createKiloQuotaProbe();
