import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Kimi Code 有两套额度,都是只读接口,都不碰会话:
// 1. Kimi For Coding(包月)的 quota 窗口:`GET {codingBase}/usages`,Bearer 认 coding 专属
//    key(KIMI_API_KEY)或 OAuth access token——普通 moonshot 平台的 sk key 不认这个接口。
//    codingBase 默认 `https://api.kimi.com/coding/v1`(国际 `https://api.kimi.ai/coding/v1`),
//    返回 `usages: { limit_5h, limit_7d, limit_month_total, limit_month_code }`,
//    每项 `{ used_ratio, reset_time }`,外加 `boosterWallet`(加油包余额,单位是分)。
//    凭据优先读 `~/.kimi/config.toml` 里 `[providers."kimi-code-plan-cn"|"kimi-code-plan-global"]`
//    段的 `api_key` 和 `api`(base URL),没有才用环境变量 KIMI_API_KEY。
// 2. Moonshot 平台按量余额:`GET {platformBase}/users/me/balance`,Bearer 认平台 API Key,
//    返回 `available_balance` / `cash_balance` / `voucher_balance`(人民币元)。
//    platformBase 默认 `https://api.moonshot.cn/v1`(国际 `https://api.moonshot.ai/v1`),
//    凭据优先读 config.toml 里 `[providers."managed:moonshot-cn"|"managed:moonshot-ai"]` 段的
//    `api_key` + `base_url`,没有才用环境变量 MOONSHOT_API_KEY。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64 * 1024;
const CODING_BASE_CN = "https://api.kimi.com/coding/v1";
const CODING_BASE_GLOBAL = "https://api.kimi.ai/coding/v1";
const PLATFORM_BASE_CN = "https://api.moonshot.cn/v1";
const CODING_API_KEY_ENV = "KIMI_API_KEY";
const PLATFORM_API_KEY_ENV = "MOONSHOT_API_KEY";
const CONFIG_FILE = "${KIMI_HOME:-~/.kimi}/config.toml";
const PLATFORM_CONSOLE_URL = "https://platform.moonshot.cn/console";

/** Kimi For Coding 的窗口:接口字段 → 窗口 id、窗口长度(分钟)。数组顺序就是展示顺序。 */
const CODING_WINDOWS = [
  { field: "limit_5h", id: "kimiFiveHour", windowDurationMins: 300 },
  { field: "limit_7d", id: "kimiWeekly", windowDurationMins: 10_080 },
  { field: "limit_month_total", id: "kimiMonthTotal", windowDurationMins: 43_200 },
  { field: "limit_month_code", id: "kimiMonthCode", windowDurationMins: 43_200 },
] as const;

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

/** npx / node / bun 启动器把kimi 的包当参数传(Registry 分发是 `npx @moonshot-ai/kimi-code@<版本> acp`)。 */
function launchesKimiPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  // 裸包名 `kimi` / `kimi@x.y.z`;别把 kimchi 之类的名字蹭进来
  if (normalized === "kimi" || normalized.startsWith("kimi@")) return true;
  // 包名kimi-code / kimi-cli(含带作用域的 @moonshot-ai/kimi-code)
  return /(^|[/@])kimi(-code|-cli)(@|$|[-/])/.test(normalized);
}

export function isKimiTarget(target: QuotaProbeTarget): boolean {
  const provider = target.provider.toLowerCase();
  if (provider === "kimi" || provider.startsWith("kimi-") || provider.endsWith("-kimi"))
    return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (name === "kimi" || name === "kimi.exe" || name === "kimi.cmd" || name === "kimi.js")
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
    return rest.some(launchesKimiPackage);
  }
  return false;
}

/** 展开 `${VAR}` / `${VAR:-默认值}` 和开头的 `~`(与 deepseek 探针的 `expandPath` 同一规则,不导出避免 `export *` 冲突)。 */
function expandPath(path: string, env: Env, home = homedir()): string {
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

/**
 * 极简 TOML 读取:只认 `[section]` 段头和段里的 `key = "value"`(也认单引号、无引号的数字/布尔)。
 * 够解析 ~/.kimi/config.toml 这种由 kimi 自己写的配置。
 */
export function parseTomlSections(text: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const section = /^\[([^\]]+)\]$/.exec(line)?.[1]?.trim();
    if (section !== undefined) {
      const key = section.replace(/"/g, "").toLowerCase();
      current = sections.get(key) ?? new Map<string, string>();
      sections.set(key, current);
      continue;
    }
    if (current === null) continue;
    const hit = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (hit === null) continue;
    const value = hit[2]!
      .trim()
      .replace(/^(['"])([\s\S]*)\1$/, "$2")
      .trim();
    current.set(hit[1]!.toLowerCase(), value);
  }
  return sections;
}

export function readKimiConfig(home: string, env: Env): Map<string, Map<string, string>> {
  try {
    return parseTomlSections(readFileSync(expandPath(CONFIG_FILE, env, home), "utf8"));
  } catch {
    return new Map();
  }
}

export interface KimiCredentials {
  /** coding 接口的 base URL 和 key;没有是 null。 */
  readonly coding: { readonly base: string; readonly key: string } | null;
  /** 平台余额接口的 base URL 和 key;没有是 null。 */
  readonly platform: { readonly base: string; readonly key: string } | null;
}

/** 两把 key 都从 config.toml 优先,其次环境变量(与实例环境变量合并)。 */
export function kimiCredentials(env: Env, home = homedir()): KimiCredentials {
  const sections = readKimiConfig(home, env);
  const plan =
    sections.get("providers.kimi-code-plan-cn") ?? sections.get("providers.kimi-code-plan-global");
  const planGlobal =
    sections.get("providers.kimi-code-plan-global") !== undefined &&
    sections.get("providers.kimi-code-plan-cn") === undefined;
  const codingKey =
    (plan?.get("api_key") ?? "").replace(/^["']|["']$/g, "") ||
    env[CODING_API_KEY_ENV]?.trim() ||
    "";
  const codingBaseRaw = plan?.get("api") ?? plan?.get("base_url") ?? "";
  const coding: KimiCredentials["coding"] =
    codingKey === ""
      ? null
      : {
          key: codingKey,
          base:
            codingBaseRaw !== "" ? codingBaseRaw : planGlobal ? CODING_BASE_GLOBAL : CODING_BASE_CN,
        };
  const managed =
    sections.get("providers.managed:moonshot-cn") ?? sections.get("providers.managed:moonshot-ai");
  const platformKey =
    (managed?.get("api_key") ?? "").replace(/^["']|["']$/g, "") ||
    env[PLATFORM_API_KEY_ENV]?.trim() ||
    "";
  const platformBaseRaw = managed?.get("base_url") ?? managed?.get("api") ?? "";
  const platform: KimiCredentials["platform"] =
    platformKey === ""
      ? null
      : {
          key: platformKey,
          base: platformBaseRaw !== "" ? platformBaseRaw : PLATFORM_BASE_CN,
        };
  return { coding, platform };
}

const clampPercent = (value: number | null): number => Math.min(100, Math.max(0, value ?? 0));

/** moonshot / kimi 的接口都包一层 `{"code":0,"data":{…}}` 信封,先解包。 */
function unwrapEnvelope(payload: unknown): unknown {
  if (isRecord(payload) && isRecord(payload["data"])) return payload["data"];
  return payload;
}

/** `reset_time` 可能是 epoch 秒/毫秒或 ISO 字符串,统一成 epoch 秒。 */
export function resetEpochOf(value: unknown): number | null {
  const asNum = asNumber(value);
  if (asNum !== null) {
    if (asNum > 1e12) return Math.floor(asNum / 1000);
    if (asNum > 1e9) return Math.floor(asNum);
    return null;
  }
  const text = asString(value);
  if (text === null) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/** `{codingBase}/usages` 的响应换成窗口(5 小时 → 每周 → 每月总额 → 每月 Coding)。 */
export function codingWindowsOf(payload: unknown): QuotaWindow[] {
  const body = unwrapEnvelope(payload);
  const usages = isRecord(body) && isRecord(body["usages"]) ? body["usages"] : {};
  const windows: QuotaWindow[] = [];
  for (const known of CODING_WINDOWS) {
    const entry = usages[known.field];
    if (!isRecord(entry)) continue;
    const ratio = asNumber(entry["used_ratio"]);
    if (ratio === null) continue;
    const usedPercent = clampPercent(ratio * 100);
    windows.push({
      usedPercent,
      windowDurationMins: known.windowDurationMins,
      resetsAt: resetEpochOf(entry["reset_time"]),
      id: known.id,
      ...(usedPercent >= 100 ? { limited: true } : {}),
    });
  }
  return windows;
}

/** boosterWallet(加油包)余额:分 → 元,带币种。 */
export function boosterBalanceOf(
  payload: unknown,
): { readonly balance: string; readonly currency: string } | null {
  const body = unwrapEnvelope(payload);
  const wallet = isRecord(body) && isRecord(body["boosterWallet"]) ? body["boosterWallet"] : null;
  if (wallet === null) return null;
  const cents = asNumber(wallet["balanceCents"]);
  if (cents === null) return null;
  const currency = asString(wallet["currency"]) ?? "CNY";
  const amount = (cents / 100).toFixed(2);
  return {
    balance: currency.toUpperCase() === "CNY" ? `¥${amount}` : `${currency} ${amount}`,
    currency,
  };
}

/** `{platformBase}/users/me/balance` 的响应换成余额行(人民币)。 */
export function platformBalanceOf(
  payload: unknown,
): { readonly balance: string; readonly available: boolean } | null {
  const body = unwrapEnvelope(payload);
  if (!isRecord(body)) return null;
  const available = asNumber(body["available_balance"]);
  if (available === null) return null;
  const voucher = asNumber(body["voucher_balance"]) ?? 0;
  const parts = [`¥${available.toFixed(2)}`];
  if (voucher > 0) parts.push(`¥${voucher.toFixed(2)} (voucher)`);
  return {
    balance: parts.join(" / "),
    available: body["is_available"] !== false && available > 0,
  };
}

export interface KimiQuotaData {
  /** coding `/usages` 的响应;接口不可用或没有 key 是 null。 */
  readonly coding: unknown;
  /** 平台 `/users/me/balance` 的响应;没有 key 是 null。 */
  readonly balance: unknown;
}

/** 两份数据合成额度快照:有 coding 窗口是订阅(Coding Plan),只有余额是 API Key 按量。 */
export function parseKimiQuota(
  agentId: string,
  provider: string,
  data: KimiQuotaData,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  const windows = data.coding === null ? [] : codingWindowsOf(data.coding);
  const balance = data.balance === null ? null : platformBalanceOf(data.balance);
  const booster = data.coding === null ? null : boosterBalanceOf(data.coding);
  if (windows.length === 0 && balance === null && booster === null) {
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      message: "Kimi did not report quota windows or a balance for these credentials.",
    };
  }
  const credits: QuotaCredits | null =
    balance !== null
      ? { hasCredits: balance.available, unlimited: false, balance: balance.balance, kind: "money" }
      : booster !== null
        ? { hasCredits: true, unlimited: false, balance: booster.balance, kind: "money" }
        : null;
  return {
    ...base,
    status: "ok",
    accountType: windows.length > 0 ? "subscription" : "apiKey",
    ...(windows.length > 0 ? { planType: "Kimi For Coding" } : {}),
    primary: windows[0] ?? null,
    secondary: windows[1] ?? null,
    ...(windows.length > 2 ? { extra: windows.slice(2) } : {}),
    ...(credits === null ? {} : { credits }),
    workspace: { name: null, url: PLATFORM_CONSOLE_URL },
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
  "No Kimi credentials on the server. Set KIMI_API_KEY (Kimi For Coding) or MOONSHOT_API_KEY, or configure api_key in ~/.kimi/config.toml.";

/** 一个只读请求的结果:非 2xx 也带 body,让调用方自己判断(404 在 coding 接口里是"没有订阅"的正常情况)。 */
interface ApiReply {
  readonly status: number;
  readonly body: unknown;
}

async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  key: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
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
      method: "GET",
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      signal: controller.signal,
    });
    const text = (await response.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new Error(
      timedOut
        ? `Kimi request timed out after ${timeoutMs}ms.`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface CreateKimiQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 读凭据用的主目录(测试用);默认 `os.homedir()`。 */
  readonly home?: string | undefined;
}

export function createKimiQuotaProbe(options?: CreateKimiQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const home = options?.home ?? homedir();

  return {
    id: "kimi",
    matches: isKimiTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      if (signal?.aborted === true) return errorSnapshot(target, "error", "Quota probe aborted.");
      const env = { ...process.env, ...target.env };
      const creds = kimiCredentials(env, home);
      if (creds.coding === null && creds.platform === null)
        return errorSnapshot(target, "unauthenticated", NOT_SIGNED_IN);

      let coding: unknown = null;
      if (creds.coding !== null) {
        let reply: ApiReply;
        try {
          reply = await getJson(
            fetchImpl,
            `${creds.coding.base.replace(/\/+$/, "")}/usages`,
            creds.coding.key,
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
        if (reply.status === 401 || reply.status === 403) {
          return errorSnapshot(
            target,
            "unauthenticated",
            "Kimi rejected KIMI_API_KEY (or the coding key in ~/.kimi/config.toml). Use a Kimi For Coding key or log in.",
          );
        }
        // 404 = 这个 key 没有 Coding Plan 订阅,是正常情况,只查余额
        if (reply.status >= 200 && reply.status < 300) coding = reply.body;
        else if (reply.status >= 500) {
          return errorSnapshot(
            target,
            "error",
            `Kimi usages request failed (HTTP ${reply.status}).`,
          );
        }
      }

      let balance: unknown = null;
      if (creds.platform !== null) {
        let reply: ApiReply;
        try {
          reply = await getJson(
            fetchImpl,
            `${creds.platform.base.replace(/\/+$/, "")}/users/me/balance`,
            creds.platform.key,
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
        if (reply.status === 401 || reply.status === 403) {
          return errorSnapshot(
            target,
            "unauthenticated",
            "Moonshot rejected MOONSHOT_API_KEY (or the api_key in ~/.kimi/config.toml).",
          );
        }
        if (reply.status >= 200 && reply.status < 300) balance = reply.body;
        else if (reply.status >= 500) {
          return errorSnapshot(
            target,
            "error",
            `Moonshot balance request failed (HTTP ${reply.status}).`,
          );
        }
      }

      return parseKimiQuota(target.agentId, target.provider, { coding, balance }, Date.now());
    },
  };
}

export const kimiQuotaProbe: QuotaProbe = createKimiQuotaProbe();
