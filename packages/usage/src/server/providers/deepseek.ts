import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// DeepSeek Harness 的额度就是 DeepSeek 平台账号里的余额(充值 + 赠送),没有窗口、没有重置时间:
// 官方只给一个只读的钱接口 `GET /user/balance`,按 API Key 取,返回 `balance_infos` 里各币种的
// 总额度/赠送/充值。所以读的是 key 自己,不是会话:Key 从它自己存的地方取——$DSH_HOME/.credentials.yaml
// (`deepseek-acp --setup` 写的就是这里;DSH 0.2 起凭据文件压过环境变量)或 DEEPSEEK_API_KEY。
// 路径与 server 端 `AgentDef.credentials` 是同一份约定,那边只看"有没有",这里要拿它的值。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 8 * 1024;
const BALANCE_URL = "https://api.deepseek.com/user/balance";
const USAGE_URL = "https://platform.deepseek.com/usage";
/** 凭据文件里存这把 key 的名字(harness 的 `credentialRef('DEEPSEEK_API_KEY')`)。 */
const CREDENTIAL_KEY = "DEEPSEEK_API_KEY";
const CREDENTIAL_FILE = "${DSH_HOME:-~/.dsh}/.credentials.yaml";

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = { USD: "$", CNY: "¥" };

type Env = Readonly<Record<string, string | undefined>>;

function baseNameLower(filePath: string): string {
  return filePath.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** 参数里带 `deepseek-acp` 包的就算(可能是 npx / node / bun 启动的)。 */
function launchesDeepSeekPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  const index = normalized.indexOf("deepseek-acp");
  if (index === -1) return false;
  const tail = normalized.slice(index + "deepseek-acp".length);
  const head = normalized.slice(0, index);
  // 前面是包作用域(`@acme/deepseek-acp`)或路径分隔符,后面只能是版本号/参数/子路径
  return (head === "" || head.endsWith("/") || head.endsWith("@")) && /^(@|$|[/-])/.test(tail);
}

export function isDeepSeekTarget(target: QuotaProbeTarget): boolean {
  if (target.provider === "deepseek") return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (name === "deepseek-acp" || name === "deepseek-acp.exe" || name === "deepseek-acp.js")
    return true;
  if (name === "npx" || name === "node" || name === "bun" || name === "bunx") {
    return rest.some(launchesDeepSeekPackage);
  }
  return false;
}

/** 展开 `${VAR}` / `${VAR:-默认值}` 和开头的 `~`(与 server 端 `expandCredentialPath` 同一规则)。 */
export function expandPath(path: string, env: Env, home = homedir()): string {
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

/** 凭据文件里这个 key 的值;没有、是空的/`~`/`null`、或者文件读不了都算没有。 */
function storedKey(file: string, key: string): string | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hit = new RegExp(`^[ \\t]*${escaped}[ \\t]*:[ \\t]*(.*)$`, "m").exec(text);
  const raw = hit?.[1]?.trim() ?? "";
  const value = raw.replace(/^(['"])(.*)\1$/, "$2").trim();
  return value === "" || value === "~" || value === "null" ? null : value;
}

/** API Key:先看凭据文件(harness 的优先级),再看环境变量;都没有是 null。 */
export function deepSeekApiKey(env: Env, home = homedir()): string | null {
  const fromFile = storedKey(expandPath(CREDENTIAL_FILE, env, home), CREDENTIAL_KEY);
  if (fromFile !== null) return fromFile;
  const fromEnv = env[CREDENTIAL_KEY];
  return fromEnv === undefined || fromEnv.trim() === "" ? null : fromEnv.trim();
}

function money(currency: string, amount: string): string {
  const symbol = CURRENCY_SYMBOLS[currency.toUpperCase()];
  return symbol === undefined ? `${currency} ${amount}`.trim() : `${symbol}${amount}`;
}

/** `/user/balance` 的响应换成额度快照:余额放 `credits`,账号类型是 API Key。 */
export function parseDeepSeekQuota(
  agentId: string,
  provider: string,
  response: unknown,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  if (!isRecord(response)) {
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: "Unexpected DeepSeek balance response.",
    };
  }
  const infos = Array.isArray(response["balance_infos"]) ? response["balance_infos"] : [];
  const parts: string[] = [];
  for (const info of infos) {
    if (!isRecord(info)) continue;
    const currency = asString(info["currency"]) ?? "";
    const raw = info["total_balance"];
    const total = typeof raw === "number" ? raw.toString() : (asString(raw) ?? "");
    if (currency === "" || total.trim() === "") continue;
    parts.push(money(currency, total.trim()));
  }
  if (parts.length === 0) {
    return {
      ...base,
      status: "unsupported",
      accountType: "apiKey",
      message: "DeepSeek did not report a balance for this API key.",
    };
  }
  const available = response["is_available"] !== false;
  // 余额是钱,有钱没钱都要把数字显示出来(与 Junie 一样 `hasCredits` 恒为真);用不了时余额是 0,
  // 原因另外写进 `message`
  const credits: QuotaCredits = {
    hasCredits: true,
    unlimited: false,
    balance: parts.join(" / "),
    kind: "money",
  };
  return {
    ...base,
    status: "ok",
    accountType: "apiKey",
    credits,
    primary: null,
    secondary: null,
    workspace: { name: null, url: USAGE_URL },
    ...(available ? {} : { message: "This DeepSeek account has no remaining balance." }),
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
  "No DeepSeek API key on the server. Run `deepseek-acp --setup` for this provider, or set DEEPSEEK_API_KEY.";

export interface CreateDeepSeekQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 读凭据用的主目录(测试用);默认 `os.homedir()`。 */
  readonly home?: string | undefined;
}

export function createDeepSeekQuotaProbe(options?: CreateDeepSeekQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const home = options?.home ?? homedir();

  return {
    id: "deepseek",
    matches: isDeepSeekTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      // 用函数读,免得 TS 在 `catch` 里把 `signal.aborted` 收窄成 `false`
      const aborted = () => signal?.aborted === true;
      if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
      const env = { ...process.env, ...target.env };
      const key = deepSeekApiKey(env, home);
      if (key === null) return errorSnapshot(target, "unauthenticated", NOT_SIGNED_IN);

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      let response: Response;
      try {
        response = await fetchImpl(BALANCE_URL, {
          method: "GET",
          headers: { authorization: `Bearer ${key}`, accept: "application/json" },
          signal: controller.signal,
        });
      } catch (error) {
        if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
        return errorSnapshot(
          target,
          "error",
          timedOut
            ? `DeepSeek balance request timed out after ${timeoutMs}ms.`
            : error instanceof Error
              ? error.message
              : String(error),
        );
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }

      if (response.status === 401 || response.status === 403) {
        return errorSnapshot(
          target,
          "unauthenticated",
          "DeepSeek rejected the API key. Run `deepseek-acp --setup` again, or update DEEPSEEK_API_KEY.",
        );
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 512).trim();
        return errorSnapshot(
          target,
          "error",
          `DeepSeek balance request failed (HTTP ${response.status})${detail === "" ? "" : `: ${detail}`}`,
        );
      }
      let body: unknown;
      try {
        const text = (await response.text()).slice(0, MAX_BODY_CHARS);
        body = JSON.parse(text);
      } catch {
        return errorSnapshot(target, "error", "Unexpected DeepSeek balance response.");
      }
      return parseDeepSeekQuota(target.agentId, target.provider, body, Date.now());
    },
  };
}

export const deepseekQuotaProbe: QuotaProbe = createDeepSeekQuotaProbe();
