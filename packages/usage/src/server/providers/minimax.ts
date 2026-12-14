import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentQuotaSnapshot, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// MiniMax Code(mcode,ACP Registry 条目 `minimax-code`,包 `@minimax-ai/code-acp`,启动参数 `acp`)的用量
// 有 4 条通路,这里实现其中 3 条只读 HTTP 接口(都不碰会话、不 spawn 进程,所以是轻量探测):
// 1. `GET {base}/backend/account/token_plan/remains_percent`(Bearer API key)
//    返回 `model_remains[]`,每项带 5 小时窗口(`current_interval_used_percent` / `current_interval_status`
//    / `end_time`,毫秒)和每周窗口(`current_weekly_*` / `weekly_end_time`)。这是 mcode 自己 `/usage`
//    弹窗背后的接口。纯按量付费的 key 打这个接口没有计划窗口,再落到第 2 条。
// 2. `GET {base}/v1/token_plan/remains`(Bearer API key)
//    返回 `{code, data:{current_interval_total_count, current_interval_usage_count, current_interval_reset_time,
//    current_weekly_* ...}}`;注意 `usage_count` 字段名误导,实际给的是**剩余**额度。
// 3. `GET {base}/v1/api/openplatform/coding_plan/remains`(Bearer mcode OAuth accessToken)
//    响应结构同第 1 条。token 是 `mcode login` 写在 `${MINIMAX_DATA_DIR:-~/.minimax}/auth/<env>/<region>/mcode-public/auth.json`
//    的 `accessToken`,region 子目录(cn / en …)同时决定 base URL。
// 第 4 条(ACP 临时会话里发本地命令 `/usage`,不耗额度)留作以后兜底,这里不 spawn。
//
// base URL 分区域:国际 `https://api.minimax.io`、中国 `https://api.minimaxi.com`。候选顺序:
// 环境变量 MINIMAX_API_BASE > config.yaml 里的 base_url > auth 目录的 region(cn 开头就先试国内)>
// 默认先国际再国内。401/403 说明凭据被拒,与区域无关,直接报 unauthenticated 不再试下一个。
//
// API key 的来源:实例/进程环境变量 MCODE_PROVIDER_API_KEY 或 MINIMAX_API_KEY,其次
// `${MINIMAX_DATA_DIR:-~/.minimax}/config.yaml` 里 `mcode provider set-minimax-key` 存的 key。
// 按量付费余额没有面向普通 key 的公开接口(只有需联系销售开通的 Admin API),不查,窗口为空时提示去控制台看。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64 * 1024;
const API_BASE_GLOBAL = "https://api.minimax.io";
const API_BASE_CN = "https://api.minimaxi.com";
const CONSOLE_URL_GLOBAL = "https://platform.minimax.io/console/usage";
const CONSOLE_URL_CN = "https://platform.minimaxi.com/console/usage";
const REMAINS_PERCENT_PATH = "/backend/account/token_plan/remains_percent";
const TOKEN_PLAN_REMAINS_PATH = "/v1/token_plan/remains";
const CODING_PLAN_REMAINS_PATH = "/v1/api/openplatform/coding_plan/remains";
const DATA_DIR_TEMPLATE = "${MINIMAX_DATA_DIR:-~/.minimax}";
/** mcode 自己认的环境变量;实例环境变量里配了就优先。 */
const API_KEY_ENVS = ["MCODE_PROVIDER_API_KEY", "MINIMAX_API_KEY"] as const;
const BASE_ENV = "MINIMAX_API_BASE";
/** config.yaml 里可能存 key / base / region 的字段名。 */
const CONFIG_KEY_FIELDS = ["minimax_api_key", "api_key", "apikey"];
const CONFIG_BASE_FIELDS = ["base_url", "api", "endpoint", "api_base"];
const CONFIG_REGION_FIELDS = ["region"];

/** MiniMax 编码计划的两个窗口:接口字段前缀 → 窗口 id、窗口长度(分钟)。数组顺序就是展示顺序。 */
const PLAN_WINDOWS = [
  {
    prefix: "current_interval",
    endField: "end_time",
    id: "minimaxFiveHour",
    windowDurationMins: 300,
  },
  {
    prefix: "current_weekly",
    endField: "weekly_end_time",
    id: "minimaxWeekly",
    windowDurationMins: 10_080,
  },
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

/** npx / node / bun 启动器把 minimax 的包当参数传(Registry 分发是 `npx @minimax-ai/code-acp@<版本> acp`)。 */
function launchesMinimaxPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  // 裸包名 `minimax` / `minimax@x.y.z`;别把 minimax-xyz 之外的名字蹭进来
  if (normalized === "minimax" || normalized.startsWith("minimax@")) return true;
  // 作用域包 @minimax-ai/code 与 @minimax-ai/code-acp
  if (/@minimax-ai\/code(-acp)?(@|$|[-/])/.test(normalized)) return true;
  // 打包/直装路径:…/node_modules/@minimax-ai/…、<tools>/registry-minimax-code/<版本>/…
  return (
    /node_modules\/@minimax-ai\//.test(normalized) ||
    /(^|\/)registry-minimax-code\//.test(normalized)
  );
}

export function isMinimaxTarget(target: QuotaProbeTarget): boolean {
  if (target.provider.toLowerCase().includes("minimax")) return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (name === "mcode" || name === "mcode.exe" || name === "mcode.cmd" || name === "mcode.js")
    return true;
  if (
    name === "minimax" ||
    name === "minimax.exe" ||
    name === "minimax-code" ||
    name === "minimax-code.exe"
  )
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
    return rest.some(launchesMinimaxPackage);
  }
  return false;
}

/** 展开 `${VAR}` / `${VAR:-默认值}` 和开头的 `~`(与 deepseek/kimi 探针的 `expandPath` 同一规则,不导出避免 `export *` 冲突)。 */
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

/** 配置文件里某个字段的值(宽松地按行匹配 `key: value` 或 `key = value`,认单双引号);找不到或值是占位符算 null。 */
function yamlField(text: string, field: string): string | null {
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hit = new RegExp(`^[ \\t]*${escaped}[ \\t]*[:=][ \\t]*(.*)$`, "im").exec(text);
  const raw = hit?.[1]?.trim() ?? "";
  const value = raw.replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
  return value === "" || value === "~" || value === "null" ? null : value;
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** mcode 数据目录(默认 `~/.minimax`,可用 MINIMAX_DATA_DIR 换)。 */
export function minimaxDataDir(env: Env, home = homedir()): string {
  return expandPath(DATA_DIR_TEMPLATE, env, home);
}

/**
 * `${dataDir}/config.yaml` 里的 API key(base / region);`mcode provider set-minimax-key`
 * 就写在这里。字段名不固定,几个常见写法都认。
 */
export function minimaxConfig(dataDir: string): {
  readonly apiKey: string | null;
  readonly base: string | null;
  readonly region: string | null;
} {
  const text = readText(join(dataDir, "config.yaml"));
  if (text === null) return { apiKey: null, base: null, region: null };
  let apiKey: string | null = null;
  for (const field of CONFIG_KEY_FIELDS) {
    apiKey = yamlField(text, field);
    if (apiKey !== null) break;
  }
  let base: string | null = null;
  for (const field of CONFIG_BASE_FIELDS) {
    base = yamlField(text, field);
    if (base !== null) break;
  }
  let region: string | null = null;
  for (const field of CONFIG_REGION_FIELDS) {
    region = yamlField(text, field);
    if (region !== null) break;
  }
  return { apiKey, base, region };
}

/** mcode OAuth 登录态:扫 `auth/<env>/<region>/mcode-public/auth.json`,取第一份有 accessToken 的。 */
export function minimaxOAuthToken(
  dataDir: string,
): { readonly token: string; readonly region: string } | null {
  let envs: string[] = [];
  try {
    envs = readdirSync(join(dataDir, "auth"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return null;
  }
  for (const envName of envs.sort()) {
    let regions: string[] = [];
    try {
      regions = readdirSync(join(dataDir, "auth", envName), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      continue;
    }
    for (const region of regions.sort()) {
      const file = join(dataDir, "auth", envName, region, "mcode-public", "auth.json");
      const text = readText(file);
      if (text === null) continue;
      try {
        const parsed: unknown = JSON.parse(text);
        const token = isRecord(parsed) ? asString(parsed["accessToken"]) : null;
        if (token !== null) return { token, region };
      } catch {
        continue;
      }
    }
  }
  return null;
}

export interface MinimaxCredentials {
  /** API key(环境变量或 config.yaml);没有是 null。 */
  readonly apiKey: string | null;
  /** mcode OAuth accessToken 及其 region 目录名;没有是 null。 */
  readonly oauth: { readonly token: string; readonly region: string } | null;
  /** 候选 base URL,顺序即尝试顺序。 */
  readonly bases: ReadonlyArray<string>;
}

/** 凭据与 base 候选:env MINIMAX_API_BASE 一票否决;其次 config 的 base_url;再按 region 猜,默认先国际。 */
export function minimaxCredentials(env: Env, home = homedir()): MinimaxCredentials {
  const dataDir = minimaxDataDir(env, home);
  const config = minimaxConfig(dataDir);
  const fromEnvKey = API_KEY_ENVS.map((name) => env[name]?.trim() ?? "").find((v) => v !== "");
  const apiKey = fromEnvKey !== "" && fromEnvKey !== undefined ? fromEnvKey : config.apiKey;
  const oauth = minimaxOAuthToken(dataDir);

  const fromBaseEnv = env[BASE_ENV]?.trim() ?? "";
  if (fromBaseEnv !== "") return { apiKey, oauth, bases: [fromBaseEnv.replace(/\/+$/, "")] };
  const bases: string[] = [];
  const push = (base: string | null) => {
    if (base === null) return;
    const normalized = base.replace(/\/+$/, "");
    if (normalized !== "" && !bases.includes(normalized)) bases.push(normalized);
  };
  push(config.base);
  const region = config.region ?? oauth?.region ?? "";
  if (region.toLowerCase().startsWith("cn")) {
    push(API_BASE_CN);
    push(API_BASE_GLOBAL);
  } else {
    push(API_BASE_GLOBAL);
    push(API_BASE_CN);
  }
  return { apiKey, oauth, bases };
}

const clampPercent = (value: number | null): number => Math.min(100, Math.max(0, value ?? 0));

/** `"8%"` → 8 这种百分比字符串。 */
function percentOf(value: unknown): number | null {
  const text = asString(value);
  if (text === null) return asNumber(value);
  const hit = /(-?\d+(?:\.\d+)?)\s*%/.exec(text);
  return hit === null ? null : Number(hit[1]);
}

/** epoch 秒/毫秒或 ISO 字符串 → epoch 秒(kimi.ts 也有同名导出,这里不导出避免 `export *` 冲突)。 */
function resetEpochOf(value: unknown): number | null {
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

/** remains_percent / coding_plan/remains 里 `model_remains` 的一项 → 两个窗口;认不出是 null。 */
function windowsOfModelRemains(entry: Record<string, unknown>): QuotaWindow[] | null {
  const windows: QuotaWindow[] = [];
  for (const known of PLAN_WINDOWS) {
    const usedPercent = percentOf(entry[`${known.prefix}_used_percent`]);
    const status = asNumber(entry[`${known.prefix}_status`]);
    if (usedPercent === null && status === null) continue;
    const clamped = clampPercent(usedPercent);
    windows.push({
      usedPercent: clamped,
      windowDurationMins: known.windowDurationMins,
      resetsAt: resetEpochOf(entry[known.endField]),
      id: known.id,
      // status:1 = 有额度,2 = 已耗尽,3 = 不限额;耗尽或跑满都标 limited
      ...(status === 2 || clamped >= 100 ? { limited: true } : {}),
    });
  }
  return windows.length === 0 ? null : windows;
}

/**
 * `remains_percent` / `coding_plan/remains` 的响应 → 窗口(5 小时 → 每周)。
 * `model_remains` 优先取 `model_name === "general"` 的那项,没有就取第一项;整个数组空(按量付费账号)是 null。
 */
export function parseRemainsPercent(payload: unknown): QuotaWindow[] | null {
  if (!isRecord(payload)) return null;
  // 也认 `{base_resp:{status_code…}, model_remains:[…]}` 之外的裸数组
  const list = Array.isArray(payload["model_remains"]) ? payload["model_remains"] : null;
  if (list === null) return null;
  const entries = list.filter(isRecord);
  if (entries.length === 0) return null;
  const general =
    entries.find((entry) => asString(entry["model_name"]) === "general") ?? entries[0]!;
  return windowsOfModelRemains(general);
}

/**
 * `/v1/token_plan/remains` 的响应 → 窗口。信封 `{code, data:{…}}` 先解开;
 * `current_interval_usage_count` 实际是剩余额度,已用百分比 = (1 - 剩余/总额) * 100。
 */
export function parseTokenPlanRemains(payload: unknown): QuotaWindow[] | null {
  let body: unknown = payload;
  if (isRecord(body) && "data" in body) body = body["data"];
  if (!isRecord(body)) return null;
  const windows: QuotaWindow[] = [];
  for (const known of PLAN_WINDOWS) {
    const total = asNumber(body[`${known.prefix}_total_count`]);
    const remaining = asNumber(body[`${known.prefix}_usage_count`]);
    const reset = resetEpochOf(body[`${known.prefix}_reset_time`]);
    if (total === null && remaining === null && reset === null) continue;
    const usedPercent =
      total !== null && total > 0 && remaining !== null
        ? clampPercent((1 - remaining / total) * 100)
        : 0;
    windows.push({
      usedPercent,
      windowDurationMins: known.windowDurationMins,
      resetsAt: reset,
      id: known.id,
      ...(usedPercent >= 100 ? { limited: true } : {}),
    });
  }
  return windows.length === 0 ? null : windows;
}

export interface MinimaxQuotaData {
  readonly windows: ReadonlyArray<QuotaWindow> | null;
  /** 走的是哪条接口,决定套餐名。 */
  readonly source: "remainsPercent" | "tokenPlanRemains" | "codingPlan";
  /** 实际请求成功的 base URL,用它挑控制台链接。 */
  readonly base: string;
}

/** 控制台用量页:国际 platform.minimax.io,国内 platform.minimaxi.com。 */
export function consoleUrlOf(base: string): string {
  try {
    return new URL(base).hostname.includes("minimaxi.com") ? CONSOLE_URL_CN : CONSOLE_URL_GLOBAL;
  } catch {
    return CONSOLE_URL_GLOBAL;
  }
}

/** 两份数据合成额度快照:编码计划的订阅账号画 5 小时 / 每周两个窗口。 */
export function parseMinimaxQuota(
  agentId: string,
  provider: string,
  data: MinimaxQuotaData,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  const workspace = { name: null, url: consoleUrlOf(data.base) };
  if (data.windows === null || data.windows.length === 0) {
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      workspace,
      message:
        "This MiniMax account has no coding-plan quota windows (pay-as-you-go accounts have none). Check the balance in the console.",
    };
  }
  return {
    ...base,
    status: "ok",
    accountType: "subscription",
    planType: data.source === "codingPlan" ? "MiniMax Coding Plan" : "Token Plan",
    primary: data.windows[0] ?? null,
    secondary: data.windows[1] ?? null,
    ...(data.windows.length > 2 ? { extra: data.windows.slice(2) } : {}),
    workspace,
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
  "No MiniMax credentials on the server. Set MINIMAX_API_KEY or MCODE_PROVIDER_API_KEY in this provider's environment variables, run `mcode login`, or set the key via `mcode provider set-minimax-key`.";

const KEY_REJECTED =
  "MiniMax rejected the API key. Update MINIMAX_API_KEY / MCODE_PROVIDER_API_KEY, or run `mcode provider set-minimax-key` again.";

const OAUTH_REJECTED = "MiniMax rejected the mcode login token. Log in again with `mcode login`.";

/** 一个只读请求的结果:非 2xx 也带 body,让调用方自己判断。 */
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
        ? `MiniMax request timed out after ${timeoutMs}ms.`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** 在每个候选 base 上依次打接口;401/403 立即返回(与区域无关),其余失败换下一个 base。 */
async function requestAcrossBases(
  fetchImpl: typeof fetch,
  bases: ReadonlyArray<string>,
  path: string,
  key: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<{ readonly reply: ApiReply; readonly base: string } | { readonly failure: string }> {
  let lastFailure = "MiniMax request failed.";
  for (const base of bases) {
    let reply: ApiReply;
    try {
      reply = await getJson(fetchImpl, `${base}${path}`, key, timeoutMs, signal);
    } catch (error) {
      if (signal?.aborted === true) throw error;
      lastFailure = error instanceof Error ? error.message : String(error);
      continue;
    }
    if (reply.status === 401 || reply.status === 403) {
      return { reply, base };
    }
    if (reply.status >= 200 && reply.status < 300) {
      return { reply, base };
    }
    // 404/400 这类"这个 base 没有这条资源"换下一个区域再试
    lastFailure = `MiniMax request failed (HTTP ${reply.status}).`;
  }
  return { failure: lastFailure };
}

export interface CreateMinimaxQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 读凭据用的主目录(测试用);默认 `os.homedir()`。 */
  readonly home?: string | undefined;
}

export function createMinimaxQuotaProbe(options?: CreateMinimaxQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const home = options?.home ?? homedir();

  return {
    id: "minimax",
    matches: isMinimaxTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      // 用函数读,免得 TS 在 `catch` 里把 `signal.aborted` 收窄成 `false`
      const aborted = () => signal?.aborted === true;
      if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
      const env = { ...process.env, ...target.env };
      const creds = minimaxCredentials(env, home);

      // 1) API key:每个 base 上先打 remains_percent(有计划窗口),不行再打同 base 的
      //    /v1/token_plan/remains(计数接口);2xx 但没窗口说明是按量付费账号,直接收兵
      if (creds.apiKey !== null) {
        const key = creds.apiKey;
        let lastFailure = "MiniMax request failed.";
        let noPlanWindows = false;
        let okBase = creds.bases[0] ?? API_BASE_GLOBAL;
        for (const base of creds.bases) {
          let percent: ApiReply | null = null;
          try {
            percent = await getJson(
              fetchImpl,
              `${base}${REMAINS_PERCENT_PATH}`,
              key,
              timeoutMs,
              signal,
            );
          } catch (error) {
            if (aborted()) throw error;
            lastFailure = error instanceof Error ? error.message : String(error);
          }
          if (percent !== null && (percent.status === 401 || percent.status === 403))
            return errorSnapshot(target, "unauthenticated", KEY_REJECTED);
          if (percent !== null && percent.status >= 200 && percent.status < 300) {
            const windows = parseRemainsPercent(percent.body);
            if (windows !== null) {
              return parseMinimaxQuota(
                target.agentId,
                target.provider,
                { windows, source: "remainsPercent", base },
                Date.now(),
              );
            }
            // 2xx 但没有计划窗口:按量付费账号,没有窗口可画
            noPlanWindows = true;
            okBase = base;
            break;
          }
          if (percent !== null) lastFailure = `MiniMax request failed (HTTP ${percent.status}).`;

          // remains_percent 走不通(404/400/5xx/网络错误),同一个 base 再碰计数接口
          let counts: ApiReply | null = null;
          try {
            counts = await getJson(
              fetchImpl,
              `${base}${TOKEN_PLAN_REMAINS_PATH}`,
              key,
              timeoutMs,
              signal,
            );
          } catch (error) {
            if (aborted()) throw error;
            lastFailure = error instanceof Error ? error.message : String(error);
          }
          if (counts !== null && (counts.status === 401 || counts.status === 403))
            return errorSnapshot(target, "unauthenticated", KEY_REJECTED);
          if (counts !== null && counts.status >= 200 && counts.status < 300) {
            const windows = parseTokenPlanRemains(counts.body);
            return parseMinimaxQuota(
              target.agentId,
              target.provider,
              { windows, source: "tokenPlanRemains", base },
              Date.now(),
            );
          }
          if (counts !== null) lastFailure = `MiniMax request failed (HTTP ${counts.status}).`;
        }
        if (noPlanWindows) {
          return parseMinimaxQuota(
            target.agentId,
            target.provider,
            { windows: null, source: "remainsPercent", base: okBase },
            Date.now(),
          );
        }
        return errorSnapshot(target, "error", lastFailure);
      }

      // 2) mcode OAuth 登录态:coding_plan/remains 只认 accessToken
      if (creds.oauth !== null) {
        const result = await requestAcrossBases(
          fetchImpl,
          creds.bases,
          CODING_PLAN_REMAINS_PATH,
          creds.oauth.token,
          timeoutMs,
          signal,
        ).catch((error: unknown) => {
          if (aborted()) throw error;
          return { failure: error instanceof Error ? error.message : String(error) };
        });
        if ("failure" in result) return errorSnapshot(target, "error", result.failure);
        if (result.reply.status === 401 || result.reply.status === 403)
          return errorSnapshot(target, "unauthenticated", OAUTH_REJECTED);
        const windows = parseRemainsPercent(result.reply.body);
        return parseMinimaxQuota(
          target.agentId,
          target.provider,
          { windows, source: "codingPlan", base: result.base },
          Date.now(),
        );
      }

      return errorSnapshot(target, "unauthenticated", NOT_SIGNED_IN);
    },
  };
}

export const minimaxQuotaProbe: QuotaProbe = createMinimaxQuotaProbe();
