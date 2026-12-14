import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// GLM(智谱)分国内(bigmodel.cn)和国外(z.ai)两套独立服务:账号、API Key、现金余额、Coding Plan
// 额度互不通用。glm-acp-agent 用 `ACP_GLM_BASE_URL` 指定 origin(只认 api.z.ai / open.bigmodel.cn /
// dev.bigmodel.cn),key 走环境变量:国际站 Z_AI_API_KEY,国内 ZHIPU_API_KEY / ZAI_API_KEY。
// 两个只读接口都不碰会话:
// 1. Coding Plan 套餐窗口: `GET {origin}/api/monitor/usage/quota/limit`,认证是**裸 key**(不带
//    Bearer);团队版带 `bigmodel-organization` / `bigmodel-project` 请求头并加 `?type=2`。
//    返回 `{code, data: {level, limits: [{type, unit, percentage, nextResetTime}]}}`:type 为
//    TOKENS_LIMIT 的是 token 额度(unit 3 = 5 小时滚动窗口, 6 = 每周, 7 = 每月;TIME_LIMIT 是
//    月度 MCP 工具次数,不作为窗口展示),percentage 是已用百分比,nextResetTime 是毫秒时间戳。
// 2. 按量现金余额: `GET {origin}/api/biz/account/query-customer-account-report`,认证是
//    `Bearer <key>`(和上面的裸 key 不同,别混),返回 `{code, data: {availableBalance, …}}`,
//    国内站是人民币、国际站是美元。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64 * 1024;
const ORIGIN_GLOBAL = "https://api.z.ai";
const ORIGIN_CN = "https://open.bigmodel.cn";
const BASE_URL_ENV = "ACP_GLM_BASE_URL";
const GLOBAL_KEY_ENV = "Z_AI_API_KEY";
const CN_KEY_ENVS = ["ZHIPU_API_KEY", "ZAI_API_KEY"] as const;
const ORG_ENV = "bigmodel-organization";
const PROJECT_ENV = "bigmodel-project";
const ALLOWED_HOSTS = new Set(["api.z.ai", "open.bigmodel.cn", "dev.bigmodel.cn"]);
const CONSOLE_URL_GLOBAL = "https://z.ai/manage-apikey/apikey-list";
const CONSOLE_URL_CN = "https://www.bigmodel.cn/console/apikeys";

/** GLM Coding Plan 的窗口:quota/limit 里 TOKENS_LIMIT 的 unit → 窗口 id、窗口长度(分钟)。数组顺序就是展示顺序。 */
const GLM_WINDOWS = [
  { unit: 3, id: "glmFiveHour", windowDurationMins: 300 },
  { unit: 6, id: "glmWeekly", windowDurationMins: 10_080 },
  { unit: 7, id: "glmMonthly", windowDurationMins: 43_200 },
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

const clampPercent = (value: number | null): number => Math.min(100, Math.max(0, value ?? 0));

/** 环境变量名归一后比较:大小写不敏感,且 `_` 和 `-` 等价(如 BIGMODEL_PROJECT)。 */
function envKeyOf(name: string): string {
  return name.toLowerCase().replace(/_/g, "-");
}

/** 环境变量名大小写不敏感地取值(实例环境变量可能写成 BIGMODEL_ORGANIZATION 之类)。 */
function envValue(env: Env, name: string): string | null {
  const exact = env[name];
  if (exact !== undefined && exact.trim() !== "") return exact.trim();
  const wanted = envKeyOf(name);
  for (const [key, value] of Object.entries(env)) {
    if (envKeyOf(key) === wanted && value !== undefined && value.trim() !== "") {
      return value.trim();
    }
  }
  return null;
}

/** `ACP_GLM_BASE_URL` 只认 https 且 host 在白名单里;非法就当没设置。 */
function normalizeBaseUrl(raw: string | null): string | null {
  if (raw === null) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;
  return url.origin;
}

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** npx / node / bun 启动器把 glm-acp-agent 包当参数传(可能带作用域和版本号)。 */
function launchesGlmPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  const index = normalized.indexOf("glm-acp-agent");
  if (index === -1) return false;
  const head = normalized.slice(0, index);
  const tail = normalized.slice(index + "glm-acp-agent".length);
  // 前面是包作用域(`@acme/glm-acp-agent`)或路径分隔符,后面只能是版本号/参数/子路径
  return (head === "" || head.endsWith("/") || head.endsWith("@")) && /^(@|$|[/-])/.test(tail);
}

export function isGlmTarget(target: QuotaProbeTarget): boolean {
  const provider = target.provider.toLowerCase();
  if (provider === "glm" || provider.startsWith("glm-") || provider.endsWith("-glm")) return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (
    name === "glm-acp-agent" ||
    name === "glm-acp-agent.exe" ||
    name === "glm-acp-agent.cmd" ||
    name === "glm-acp-agent.js"
  ) {
    return true;
  }
  if (
    name === "npx" ||
    name === "npx.cmd" ||
    name === "node" ||
    name === "node.exe" ||
    name === "bun" ||
    name === "bun.exe" ||
    name === "bunx"
  ) {
    return rest.some(launchesGlmPackage);
  }
  return false;
}

export interface GlmCredentials {
  /** 不带末尾斜杠的 origin,如 `https://api.z.ai`。 */
  readonly origin: string;
  readonly key: string;
  /** 团队版用的组织/项目 id(来自环境变量);没有是 null。 */
  readonly organization: string | null;
  readonly project: string | null;
}

/**
 * 站点和 key 的配对:国内(bigmodel.cn)与国外(z.ai)的 key 不通用,站点由 `ACP_GLM_BASE_URL`
 * 决定,没有就按哪个 key 存在来猜(Z_AI_API_KEY → 国际站,ZHIPU_API_KEY / ZAI_API_KEY → 国内站);
 * 指定了站点却只有另一站的 key 时回退到有 key 的站。两个都没有是 null。
 */
export function glmCredentials(env: Env): GlmCredentials | null {
  const globalKey = envValue(env, GLOBAL_KEY_ENV);
  const cnKey = envValue(env, CN_KEY_ENVS[0]) ?? envValue(env, CN_KEY_ENVS[1]);
  const baseOrigin = normalizeBaseUrl(envValue(env, BASE_URL_ENV));
  const byHost = (origin: string): { key: string | null; origin: string } => {
    const host = hostOf(origin) ?? "";
    return host.endsWith("z.ai") ? { key: globalKey, origin } : { key: cnKey, origin };
  };
  let picked: { key: string | null; origin: string } | null = null;
  if (baseOrigin !== null) {
    const atBase = byHost(baseOrigin);
    if (atBase.key !== null) {
      picked = atBase;
    } else {
      // 指定的站没有对应的 key,回退到另一站(两个 key 都有时不这么走)
      picked =
        globalKey !== null
          ? { key: globalKey, origin: ORIGIN_GLOBAL }
          : { key: cnKey, origin: ORIGIN_CN };
    }
  } else {
    picked =
      globalKey !== null
        ? { key: globalKey, origin: ORIGIN_GLOBAL }
        : { key: cnKey, origin: ORIGIN_CN };
  }
  if (picked === null || picked.key === null) return null;
  return {
    origin: picked.origin,
    key: picked.key,
    organization: envValue(env, ORG_ENV),
    project: envValue(env, PROJECT_ENV),
  };
}

/** bigmodel 接口包一层 `{code, data:{…}}` 信封,先解包;没有信封就原样返回。 */
function unwrapEnvelope(payload: unknown): unknown {
  if (isRecord(payload) && isRecord(payload["data"])) return payload["data"];
  return payload;
}

/** 业务码(信封里的 code):200/0 是成功,null 是没有信封或不是数字。 */
export function bizCodeOf(payload: unknown): number | null {
  if (!isRecord(payload)) return null;
  return asNumber(payload["code"]);
}

/** `nextResetTime` 是毫秒时间戳(13 位);兼容秒级和 ISO 字符串,统一成 epoch 秒。 */
function toEpochSeconds(value: unknown): number | null {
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

/** quota/limit 响应里的套餐档位(`data.level`,如 pro / max)。 */
export function glmLevelOf(payload: unknown): string | null {
  const body = unwrapEnvelope(payload);
  return isRecord(body) ? asString(body["level"]) : null;
}

/** quota/limit 响应 → 窗口(5 小时 → 每周 → 每月,按固定顺序排,不认 TIME_LIMIT)。 */
export function glmWindowsOf(payload: unknown): QuotaWindow[] {
  const body = unwrapEnvelope(payload);
  const limits = isRecord(body) && Array.isArray(body["limits"]) ? body["limits"] : [];
  const byId = new Map<string, QuotaWindow>();
  for (const item of limits) {
    if (!isRecord(item)) continue;
    if (asString(item["type"]) !== "TOKENS_LIMIT") continue;
    const known = GLM_WINDOWS.find((entry) => entry.unit === asNumber(item["unit"]));
    if (known === undefined) continue;
    const usedPercent = clampPercent(asNumber(item["percentage"]));
    byId.set(known.id, {
      usedPercent,
      windowDurationMins: known.windowDurationMins,
      resetsAt: toEpochSeconds(item["nextResetTime"]),
      id: known.id,
      ...(usedPercent >= 100 ? { limited: true } : {}),
    });
  }
  const windows: QuotaWindow[] = [];
  for (const known of GLM_WINDOWS) {
    const window = byId.get(known.id);
    if (window !== undefined) windows.push(window);
  }
  return windows;
}

export interface GlmBalance {
  readonly balance: string;
  readonly available: boolean;
  readonly currency: "CNY" | "USD";
}

/** query-customer-account-report 响应 → 现金余额(国内站 ¥,国际站 $)。 */
export function glmBalanceOf(payload: unknown, origin: string): GlmBalance | null {
  const body = unwrapEnvelope(payload);
  if (!isRecord(body)) return null;
  const available = asNumber(body["availableBalance"]);
  if (available === null) return null;
  const isGlobal = (hostOf(origin) ?? "").endsWith("z.ai");
  const currency: GlmBalance["currency"] = isGlobal ? "USD" : "CNY";
  return {
    balance: `${isGlobal ? "$" : "¥"}${available.toFixed(2)}`,
    available: available > 0,
    currency,
  };
}

export interface GlmQuotaData {
  /** quota/limit 的响应;没查或没订阅是 null。 */
  readonly quota: unknown;
  /** query-customer-account-report 的响应;没查或失败是 null。 */
  readonly balance: unknown;
  readonly origin: string;
}

/** 两份数据合成额度快照:有 Coding Plan 窗口是订阅,只有现金余额是 API Key 按量。 */
export function parseGlmQuota(
  agentId: string,
  provider: string,
  data: GlmQuotaData,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  const windows = data.quota === null ? [] : glmWindowsOf(data.quota);
  const level = data.quota === null ? null : glmLevelOf(data.quota);
  const balance = data.balance === null ? null : glmBalanceOf(data.balance, data.origin);
  if (windows.length === 0 && balance === null) {
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      message: "GLM reported neither Coding Plan quota windows nor a balance for this API key.",
    };
  }
  const credits: QuotaCredits | null =
    balance === null
      ? null
      : {
          hasCredits: balance.available,
          unlimited: false,
          balance: balance.balance,
          kind: "money",
        };
  const host = hostOf(data.origin) ?? data.origin;
  return {
    ...base,
    status: "ok",
    accountType: windows.length > 0 ? "subscription" : "apiKey",
    ...(windows.length > 0
      ? { planType: level === null ? "GLM Coding Plan" : `GLM Coding Plan (${level})` }
      : {}),
    primary: windows[0] ?? null,
    secondary: windows[1] ?? null,
    ...(windows.length > 2 ? { extra: windows.slice(2) } : {}),
    ...(credits === null ? {} : { credits }),
    workspace: {
      name: host,
      url: host.endsWith("z.ai") ? CONSOLE_URL_GLOBAL : CONSOLE_URL_CN,
    },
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
  "No GLM API key on the server. Set Z_AI_API_KEY (z.ai) or ZHIPU_API_KEY / ZAI_API_KEY (bigmodel.cn) on this provider instance; ACP_GLM_BASE_URL picks the site.";

const KEY_REJECTED =
  "GLM rejected the API key. The domestic (bigmodel.cn) and international (z.ai) keys are not interchangeable — check the env var matching the site in ACP_GLM_BASE_URL.";

/** 一个只读请求的结果:非 2xx 也带 body,让调用方自己判断(404 在 quota 接口里是"没有订阅"的正常情况)。 */
interface ApiReply {
  readonly status: number;
  readonly body: unknown;
}

async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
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
      headers,
      signal: controller.signal,
    });
    const text = (await response.text()).slice(0, MAX_BODY_CHARS);
    let body: unknown = null;
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    return { status: response.status, body };
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new Error(
      timedOut
        ? `GLM request timed out after ${timeoutMs}ms.`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface CreateGlmQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
}

export function createGlmQuotaProbe(options?: CreateGlmQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;

  return {
    id: "glm",
    matches: isGlmTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      if (signal?.aborted === true) return errorSnapshot(target, "error", "Quota probe aborted.");
      const env = { ...process.env, ...target.env };
      const creds = glmCredentials(env);
      if (creds === null) return errorSnapshot(target, "unauthenticated", NOT_SIGNED_IN);

      const team =
        creds.organization !== null && creds.project !== null
          ? { "bigmodel-organization": creds.organization, "bigmodel-project": creds.project }
          : {};
      const quotaUrl = `${creds.origin}/api/monitor/usage/quota/limit${Object.keys(team).length > 0 ? "?type=2" : ""}`;

      // quota/limit 认证是裸 key(不带 Bearer)
      let quota: unknown = null;
      try {
        const reply = await getJson(
          fetchImpl,
          quotaUrl,
          { authorization: creds.key, accept: "application/json", ...team },
          timeoutMs,
          signal,
        );
        if (reply.status === 401 || reply.status === 403) {
          return errorSnapshot(target, "unauthenticated", KEY_REJECTED);
        }
        if (reply.status >= 200 && reply.status < 300) {
          const biz = bizCodeOf(reply.body);
          if (biz !== null && (biz === 401 || biz === 403)) {
            return errorSnapshot(target, "unauthenticated", KEY_REJECTED);
          }
          // 404 /业务码非成功 = 这个 key 没有 Coding Plan 订阅,是正常情况,继续查现金余额
          quota = reply.body;
        } else if (reply.status >= 500) {
          return errorSnapshot(target, "error", `GLM quota request failed (HTTP ${reply.status}).`);
        }
      } catch (error) {
        return errorSnapshot(
          target,
          "error",
          error instanceof Error ? error.message : String(error),
        );
      }

      // 现金余额接口认证是 Bearer key
      let balance: unknown = null;
      try {
        const reply = await getJson(
          fetchImpl,
          `${creds.origin}/api/biz/account/query-customer-account-report`,
          { authorization: `Bearer ${creds.key}`, accept: "application/json" },
          timeoutMs,
          signal,
        );
        if (reply.status === 401 || reply.status === 403) {
          return errorSnapshot(target, "unauthenticated", KEY_REJECTED);
        }
        if (reply.status >= 200 && reply.status < 300) {
          const biz = bizCodeOf(reply.body);
          if (biz !== null && (biz === 401 || biz === 403)) {
            return errorSnapshot(target, "unauthenticated", KEY_REJECTED);
          }
          balance = reply.body;
        }
        // 余额接口别的失败(404 等)不致命:有 quota 窗口时照常出订阅快照
      } catch (error) {
        if (quota === null) {
          return errorSnapshot(
            target,
            "error",
            error instanceof Error ? error.message : String(error),
          );
        }
      }

      return parseGlmQuota(
        target.agentId,
        target.provider,
        { quota, balance, origin: creds.origin },
        Date.now(),
      );
    },
  };
}

export const glmQuotaProbe: QuotaProbe = createGlmQuotaProbe();
