import { createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Qoder 分国内版(Qoder CN,原灵码)和国际版两套完全隔离的账号/额度/API,用量查询也要分开走:
// - 国际版:CLI 是 `qodercli`(npm @qoder-ai/qodercli),配置目录 `~/.qoder`(QODER_CONFIG_DIR 可覆盖),
//   登录态在 `{配置目录}/.auth`:旧版是 JSON 文件;1.2.4 起改成目录,`user` 是 AES-128-CBC 加密的
//   JSON(`machine_id` 的前 16 个字符同时当 key 和 IV),token 形如 dt-/jt-/pt-。用量接口
//   `GET https://openapi.qoder.sh/api/v2/quota/usage`(备用域 api1/2/3.qoder.sh),
//   Bearer 认 job token。PAT(`pt-…`,环境变量 QODER_PERSONAL_ACCESS_TOKEN 或控制台建的)不能直接用,
//   要先 `POST /api/v1/jobToken/exchange` 换成 `jt-…`(24h,jrt- 可刷新)。返回
//   `{ userType, totalUsagePercentage, expiresAt, userQuota, addOnQuota }`,
//   每个池 `{ total, used, remaining, percentage, unit: "credits", expiresAt?, detailUrl? }`。
// - 国内版:CLI 是 `qoderclicn`(npm @qodercn-ai/qoderclicn),配置目录 `~/.qoder-cn`(QODERCN_CONFIG_DIR),
//   登录态 `{配置目录}/.auth` 里的 OAuth access token(`dt-…`),格式同国际版。用量接口
//   `GET https://openapi.qoder.com.cn/sash/api/v2/me/usage`——PAT 对这个接口无效,只认 OAuth token。
//   返回 `{ qoderUsage: { usageType, isQuotaExceeded, userQuota, addOnQuota,
//   orgResourcePackage, dedicatedResourcePackages[] } }`(企业版 displayMode 只返外链)。
// 两个接口都不开 ACP 会话、不碰密钥文件之外的东西,只读本机登录态 + 一个只读 GET。
// 套餐额度(userQuota)是计费周期内有效、到期清零(expiresAt 就是重置时间);附加包(addOnQuota /
// dedicatedResourcePackages)各自有过期时间(购买/赠送起 30 天),优先消耗先到期的。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64 * 1024;
const OPENAPI_GLOBAL = "https://openapi.qoder.sh";
const OPENAPI_CN = "https://openapi.qoder.com.cn";
const GLOBAL_USAGE_URL = "https://qoder.com/account/usage";
const CN_USAGE_URL = "https://qoder.com.cn/account/usage";
const GLOBAL_CONFIG_DIR_ENV = "QODER_CONFIG_DIR";
const CN_CONFIG_DIR_ENV = "QODERCN_CONFIG_DIR";
const GLOBAL_PAT_ENV = "QODER_PERSONAL_ACCESS_TOKEN";

type Env = Readonly<Record<string, string | undefined>>;

type Region = "global" | "cn";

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

/** npx / node / bun 启动器把 qoder 的包当参数传(Registry 分发可能是 npx 形式)。 */
function launchesQoderPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  return (
    /(^|[/@])qodercli(@|$|[-/])/.test(normalized) ||
    /(^|[/@])qoderclicn(@|$|[-/])/.test(normalized) ||
    /(^|[/@])@qoder-ai\/qodercli(@|$|[-/])/.test(normalized) ||
    /(^|[/@])@qodercn-ai\/qoderclicn(@|$|[-/])/.test(normalized) ||
    normalized === "qoder" ||
    normalized.startsWith("qoder@")
  );
}

export function isQoderTarget(target: QuotaProbeTarget): boolean {
  const provider = target.provider.toLowerCase();
  if (provider === "qoder" || provider.includes("qoder")) return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (
    name === "qodercli" ||
    name === "qodercli.exe" ||
    name === "qodercli.js" ||
    name === "qoderclicn" ||
    name === "qoderclicn.exe" ||
    name === "qoderclicn.js" ||
    name === "qoder" ||
    name === "qoder.exe" ||
    name === "qoder-cn" ||
    name === "qoder-cn.exe"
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
    return rest.some(launchesQoderPackage);
  }
  return false;
}

/** 该 target 走国内版还是国际版:命令/provider 带 cn 字样就是国内版;否则看哪边的登录态文件在。 */
export function qoderRegionOf(target: QuotaProbeTarget, env: Env, home = homedir()): Region {
  const text = `${target.provider} ${target.command.join(" ")}`.toLowerCase();
  if (
    text.includes("qoderclicn") ||
    text.includes("qodercn") ||
    text.includes("@qodercn-ai") ||
    text.includes("qoder-cn")
  ) {
    return "cn";
  }
  if (text.includes("qoder"))
    return hasAuthFile("global", env, home)
      ? "global"
      : hasAuthFile("cn", env, home)
        ? "cn"
        : "global";
  return hasAuthFile("cn", env, home) && !hasAuthFile("global", env, home) ? "cn" : "global";
}

function configDirOf(region: Region, env: Env, home = homedir()): string {
  const fromEnv = env[region === "global" ? GLOBAL_CONFIG_DIR_ENV : CN_CONFIG_DIR_ENV];
  if (fromEnv !== undefined && fromEnv.trim() !== "") return fromEnv.trim();
  return join(home, region === "global" ? ".qoder" : ".qoder-cn");
}

function hasAuthFile(region: Region, env: Env, home = homedir()): boolean {
  const authPath = join(configDirOf(region, env, home), ".auth");
  try {
    readFileSync(authPath, "utf8");
    return true;
  } catch {
    // 1.2.4 起 `.auth` 是目录,登录态在 `user` 里
  }
  try {
    readFileSync(join(authPath, "user"));
    return true;
  } catch {
    return false;
  }
}

export interface QoderToken {
  readonly token: string;
  /** dt- = 桌面 OAuth access token;jt- = PAT 交换的 job token;pt- = Personal Access Token。 */
  readonly kind: "dt" | "jt" | "pt";
}

const TOKEN_KEYS = ["accessToken", "access_token", "token", "securityOauthToken"];
const TOKEN_PREFIX = /^(dt|jt|pt)-/;

/**
 * 解密 Qoder CLI 1.2.4 的 `.auth/user`:AES-128-CBC + PKCS7,标准 base64,
 * key 和 IV 都是 `machine_id` 的前 16 个字符(UTF-8)。
 */
export function decryptQoderCredential(encrypted: string, machineId: string): string | null {
  const key = Buffer.from(machineId.trim().slice(0, 16), "utf8");
  if (key.length !== 16) return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, key);
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted.trim(), "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

/** 从 `.auth` JSON 里捞 token:先认常见字段名,再兜底在浅层里扫描带前缀的字符串值。 */
export function tokenFromAuthJson(text: string): QoderToken | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const ofToken = (value: unknown): QoderToken | null =>
    typeof value === "string" && TOKEN_PREFIX.test(value)
      ? { token: value, kind: value.slice(0, 2) as QoderToken["kind"] }
      : null;
  const walk = (node: unknown, depth: number): QoderToken | null => {
    if (!isRecord(node) || depth > 3) return null;
    for (const key of TOKEN_KEYS) {
      const hit = ofToken(node[key]);
      if (hit !== null) return hit;
    }
    for (const value of Object.values(node)) {
      const hit = ofToken(value) ?? walk(value, depth + 1);
      if (hit !== null) return hit;
    }
    return null;
  };
  return walk(parsed, 0);
}

function tokenFromAuthPath(authPath: string): QoderToken | null {
  try {
    const legacy = tokenFromAuthJson(readFileSync(authPath, "utf8"));
    if (legacy !== null) return legacy;
  } catch {
    // 旧版 JSON 文件没有,看 1.2.4 的 `.auth/` 目录
  }
  try {
    const user = readFileSync(join(authPath, "user"), "utf8");
    const plain = tokenFromAuthJson(user);
    if (plain !== null) return plain;
    const machineId = readFileSync(join(authPath, "machine_id"), "utf8");
    const decrypted = decryptQoderCredential(user, machineId);
    return decrypted === null ? null : tokenFromAuthJson(decrypted);
  } catch {
    return null;
  }
}

/** 读某一边的登录态:配置目录下的 `.auth`(旧文件或新目录);国际版还认环境变量里的 PAT。都没有是 null。 */
export function qoderTokenOf(region: Region, env: Env, home = homedir()): QoderToken | null {
  const fromFile = tokenFromAuthPath(join(configDirOf(region, env, home), ".auth"));
  if (fromFile !== null) return fromFile;
  if (region === "global") {
    const pat = env[GLOBAL_PAT_ENV]?.trim();
    if (pat !== undefined && pat !== "" && TOKEN_PREFIX.test(pat)) {
      return { token: pat, kind: pat.slice(0, 2) as QoderToken["kind"] };
    }
  }
  return null;
}

/** 一个额度池(套餐或附加资源包)的原始字段。 */
interface RawPool {
  readonly name: string | null;
  readonly total: number | null;
  readonly used: number | null;
  readonly remaining: number | null;
  readonly percentage: number | null;
  readonly expiresAt: number | null;
  readonly unit: string | null;
  readonly detailUrl: string | null;
}

function poolOf(value: unknown, fallbackName: string | null): RawPool | null {
  if (!isRecord(value)) return null;
  const total = asNumber(value["total"]);
  const used = asNumber(value["used"]);
  const remaining = asNumber(value["remaining"]);
  const percentage = asNumber(value["percentage"]);
  if (total === null && used === null && remaining === null && percentage === null) return null;
  let expiresAt = asNumber(value["expiresAt"]);
  if (expiresAt !== null) {
    // 接口给的是毫秒 epoch
    if (expiresAt > 1e12) expiresAt = Math.floor(expiresAt / 1000);
    else if (expiresAt > 1e9) expiresAt = Math.floor(expiresAt);
    else expiresAt = null;
  }
  return {
    name: asString(value["name"]) ?? asString(value["label"]) ?? fallbackName,
    total,
    used,
    remaining,
    percentage,
    expiresAt,
    unit: asString(value["unit"]),
    detailUrl: asString(value["detailUrl"]),
  };
}

export interface NormalizedQoderUsage {
  readonly region: Region;
  readonly planType: string | null;
  /** 第一个是套餐(userQuota),后面是各附加资源包。 */
  readonly pools: ReadonlyArray<RawPool>;
  readonly planExpiresAt: number | null;
  readonly isQuotaExceeded: boolean;
  readonly totalUsagePercentage: number | null;
}

/** 国际版 `/api/v2/quota/usage` 和国内版 `/sash/api/v2/me/usage` 两种响应都归一化。 */
export function normalizeQoderUsage(region: Region, body: unknown): NormalizedQoderUsage | null {
  if (!isRecord(body)) return null;
  if (region === "cn") {
    const usage = isRecord(body["qoderUsage"]) ? body["qoderUsage"] : null;
    if (usage === null) return null;
    const pools: RawPool[] = [];
    const userQuota = poolOf(usage["userQuota"], null);
    if (userQuota !== null) pools.push(userQuota);
    const addOn = poolOf(usage["addOnQuota"], "Add-on");
    if (addOn !== null) pools.push(addOn);
    const org = poolOf(usage["orgResourcePackage"], "Org package");
    if (org !== null) pools.push(org);
    if (Array.isArray(usage["dedicatedResourcePackages"])) {
      for (const item of usage["dedicatedResourcePackages"]) {
        const pool = poolOf(item, "Resource pack");
        if (pool !== null) pools.push(pool);
      }
    }
    return {
      region,
      planType: asString(usage["usageType"]) ?? asString(body["userType"]),
      pools,
      planExpiresAt: userQuota?.expiresAt ?? epochOf(body["expiresAt"]),
      isQuotaExceeded: usage["isQuotaExceeded"] === true,
      totalUsagePercentage: asNumber(usage["totalUsagePercentage"]),
    };
  }
  const userQuota = poolOf(body["userQuota"], null);
  const addOn = poolOf(body["addOnQuota"], "Add-on");
  const pools: RawPool[] = [];
  if (userQuota !== null) pools.push(userQuota);
  if (addOn !== null) pools.push(addOn);
  return {
    region,
    planType: asString(body["userType"]),
    pools,
    planExpiresAt: epochOf(body["expiresAt"]) ?? userQuota?.expiresAt ?? null,
    isQuotaExceeded: body["isQuotaExceeded"] === true,
    totalUsagePercentage: asNumber(body["totalUsagePercentage"]),
  };
}

function epochOf(value: unknown): number | null {
  const num = asNumber(value);
  if (num === null) return null;
  if (num > 1e12) return Math.floor(num / 1000);
  if (num > 1e9) return Math.floor(num);
  return null;
}

/** 百分比:优先用 used/total 算,其次用接口给的 percentage(0-1 或 0-100 都可能,按值判断)。 */
function usedPercentOf(pool: RawPool): number {
  if (pool.total !== null && pool.total > 0 && pool.used !== null) {
    return clampPercent((pool.used / pool.total) * 100);
  }
  if (pool.percentage !== null) {
    return clampPercent(pool.percentage <= 1 ? pool.percentage * 100 : pool.percentage);
  }
  if (pool.total !== null && pool.total > 0 && pool.remaining !== null) {
    return clampPercent(((pool.total - pool.remaining) / pool.total) * 100);
  }
  return 0;
}

function windowOf(
  pool: RawPool,
  id: "qoderPlan" | "qoderAddon",
  isQuotaExceeded: boolean,
): QuotaWindow {
  const usedPercent = usedPercentOf(pool);
  const limited = usedPercent >= 100 || isQuotaExceeded;
  return {
    id,
    usedPercent,
    windowDurationMins: null,
    resetsAt: pool.expiresAt,
    ...(pool.used === null ? {} : { used: pool.used }),
    ...(pool.total === null || pool.total <= 0 ? {} : { limit: pool.total }),
    ...(pool.name !== null && id === "qoderAddon" ? { label: pool.name } : {}),
    ...(limited ? { limited: true } : {}),
  };
}

function formatCredits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded} credits`;
}

/** 归一化后的用量换成额度快照:userQuota 进主窗口,各附加包进 extra,总剩余进 credits 行。 */
export function parseQoderQuota(
  agentId: string,
  provider: string,
  usage: NormalizedQoderUsage,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  if (usage.pools.length === 0) {
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      message: "Qoder did not report quota pools for this account.",
    };
  }
  const plan = usage.pools[0]!;
  const addons = usage.pools.slice(1);
  const planWindowRaw = windowOf(plan, "qoderPlan", usage.isQuotaExceeded);
  // 套餐窗口的重置时间用整个计费周期的 expiresAt 兜底
  const planWindow: QuotaWindow =
    planWindowRaw.resetsAt === null && usage.planExpiresAt !== null
      ? { ...planWindowRaw, resetsAt: usage.planExpiresAt }
      : planWindowRaw;
  const windows = [planWindow, ...addons.map((pool) => windowOf(pool, "qoderAddon", false))];
  const totalRemaining = usage.pools.reduce((sum, pool) => sum + (pool.remaining ?? 0), 0);
  const hasPlan = (plan.total ?? 0) > 0;
  const credits: QuotaCredits = {
    hasCredits: totalRemaining > 0 && !usage.isQuotaExceeded,
    unlimited: false,
    balance: formatCredits(totalRemaining),
    kind: "credits",
  };
  return {
    ...base,
    status: "ok",
    accountType: hasPlan ? "subscription" : "unknown",
    ...(usage.planType !== null ? { planType: usage.planType } : {}),
    primary: planWindow,
    secondary: windows[1] ?? null,
    ...(windows.length > 2 ? { extra: windows.slice(2) } : {}),
    credits,
    workspace: {
      name: null,
      url:
        usage.pools.find((pool) => pool.detailUrl !== null)?.detailUrl ??
        (usage.region === "cn" ? CN_USAGE_URL : GLOBAL_USAGE_URL),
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

const NOT_SIGNED_IN = (region: Region): string =>
  region === "cn"
    ? "No Qoder CN login on the server. Run `qoderclicn login` (the CLI writes ~/.qoder-cn/.auth)."
    : "No Qoder login on the server. Run `qodercli login` (the CLI writes ~/.qoder/.auth), or set QODER_PERSONAL_ACCESS_TOKEN.";

/** 一个只读请求的结果:非 2xx 也带 body,让调用方自己判断。 */
interface ApiReply {
  readonly status: number;
  readonly body: unknown;
}

async function requestJson(
  fetchImpl: typeof fetch,
  method: "GET" | "POST",
  url: string,
  headers: Record<string, string>,
  body: string | undefined,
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
      method,
      headers: { accept: "application/json", ...headers },
      ...(body === undefined ? {} : { body }),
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
        ? `Qoder request timed out after ${timeoutMs}ms.`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface CreateQoderQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 读凭据用的主目录(测试用);默认 `os.homedir()`。 */
  readonly home?: string | undefined;
}

export function createQoderQuotaProbe(options?: CreateQoderQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const home = options?.home ?? homedir();

  return {
    id: "qoder",
    matches: isQoderTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      // 用函数读,免得 TS 在 `catch` 里把 `signal.aborted` 收窄成 `false`
      const aborted = () => signal?.aborted === true;
      if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
      const env = { ...process.env, ...target.env };
      const region = qoderRegionOf(target, env, home);
      let token = qoderTokenOf(region, env, home);
      if (token === null) return errorSnapshot(target, "unauthenticated", NOT_SIGNED_IN(region));

      const openapi = region === "cn" ? OPENAPI_CN : OPENAPI_GLOBAL;
      // 国际版的 PAT(pt-) 不能直接调用量接口,先换成 job token(jt-)
      if (region === "global" && token.kind === "pt") {
        try {
          const reply = await requestJson(
            fetchImpl,
            "POST",
            `${openapi}/api/v1/jobToken/exchange`,
            { "content-type": "application/json", "user-agent": "Qoder" },
            JSON.stringify({ personal_token: token.token }),
            timeoutMs,
            signal,
          );
          if (reply.status === 401 || reply.status === 403) {
            return errorSnapshot(
              target,
              "unauthenticated",
              "Qoder rejected QODER_PERSONAL_ACCESS_TOKEN. Create a new Personal Access Token in Qoder console settings.",
            );
          }
          if (reply.status < 200 || reply.status >= 300 || !isRecord(reply.body)) {
            return errorSnapshot(
              target,
              "error",
              `Qoder jobToken exchange failed (HTTP ${reply.status}).`,
            );
          }
          const exchanged = asString(reply.body["token"]);
          if (exchanged === null || !exchanged.startsWith("jt-")) {
            return errorSnapshot(target, "error", "Qoder jobToken exchange returned no token.");
          }
          token = { token: exchanged, kind: "jt" };
        } catch (error) {
          if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
          return errorSnapshot(
            target,
            "error",
            error instanceof Error ? error.message : String(error),
          );
        }
      }

      const usageUrl =
        region === "cn" ? `${openapi}/sash/api/v2/me/usage` : `${openapi}/api/v2/quota/usage`;
      let reply: ApiReply;
      try {
        reply = await requestJson(
          fetchImpl,
          "GET",
          usageUrl,
          { authorization: `Bearer ${token.token}`, "user-agent": "Qoder" },
          undefined,
          timeoutMs,
          signal,
        );
      } catch (error) {
        if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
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
          region === "cn"
            ? "Qoder CN rejected the stored login. Run `qoderclicn login` again (PAT is not accepted by the CN usage API)."
            : "Qoder rejected the stored login. Run `qodercli login` again, or update QODER_PERSONAL_ACCESS_TOKEN.",
        );
      }
      if (reply.status < 200 || reply.status >= 300) {
        return errorSnapshot(target, "error", `Qoder usage request failed (HTTP ${reply.status}).`);
      }
      const usage = normalizeQoderUsage(region, reply.body);
      if (usage === null) {
        return errorSnapshot(target, "error", "Unexpected Qoder usage response.");
      }
      return parseQoderQuota(target.agentId, target.provider, usage, Date.now());
    },
  };
}

export const qoderQuotaProbe: QuotaProbe = createQoderQuotaProbe();
