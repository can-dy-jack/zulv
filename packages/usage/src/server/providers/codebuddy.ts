import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// CodeBuddy Code(腾讯云,ACP Registry 条目 `codebuddy-code`,npm 包 `@tencent-ai/codebuddy-code`)
// 没有程序化的额度命令:ACP 会话里的 `cost` 只报本轮消耗,账户余额在它自己的 billing 接口上。
// 只读本机登录态发请求,不开会话、不碰模型、不耗积分:
// - 登录态在 `<数据目录>/CodeBuddyExtension/Data/Public/auth/*.info`(macOS `~/Library/Application
//   Support/...`,Linux `$XDG_DATA_HOME` 默认 `~/.local/share`,Windows `%LOCALAPPDATA%`),
//   结构 `{ account: { uid, nickname }, auth: { accessToken, domain, expiresAt } }`;
//   桌面端新版本把 token 存成加密信封(`{ $wbEncrypted: 1, envelope }`),这种读不了就跳过。
// - `POST {backend}/v2/billing/meter/get-user-resource`(body `{}`),请求头与官方 CLI 一致
//   (`X-Product: SaaS`、`Authorization: Bearer <accessToken>`、`X-User-Id`、`X-No-Enterprise-Id: 1` 等)。
//   backend 按账号域定:codebuddy.ai / workbuddy.ai 签发的 token 走 `https://www.workbuddy.ai`
//   (codebuddy.ai 已弃用,token 只认 workbuddy.ai 网关),国内版走 `https://copilot.tencent.com`。
// - 响应信封 `{ code, msg, data: { Response: { Data: { Accounts: [额度包…] } } } }`;每个包有
//   PackageName/ProductName/SubProductName、CycleCapacityRemain(Precise)/CapacityRemain(…)、
//   CycleEndTime/DeductionEndTime/ExpiredTime、CapacityUnit。
// - 额度包没有滚动窗口,只有到期时间:每个包画成 `extra` 里一个窗口(label = 包名,
//   resetsAt = 到期时间, used/limit = 已用/总量),未过期包的剩余合计进 `credits`(点数,界面显示
//   「附加点数」),套餐名进 `planType`,用量页链接进 `workspace`。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64 * 1024;
/** 国内版 billing 网关。 */
const CN_BACKEND = "https://copilot.tencent.com";
/** 国际版(codebuddy.ai / workbuddy.ai 账号)网关。 */
const INTL_BACKEND = "https://www.workbuddy.ai";
/** 拼进 User-Agent 的 CLI 版本(上游只做形态校验)。 */
const CLI_VERSION = "2.177.1";
const RESOURCE_PATH = "/v2/billing/meter/get-user-resource";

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

const round2 = (value: number): number => Math.round(value * 100) / 100;

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

const isAuthText = (text: string): boolean =>
  /unauthori[sz]ed|not (?:logged|signed) in|log ?in required|authentication required|expired|invalid token/i.test(
    text,
  );

/** npx / node / bun 启动器把 codebuddy 的包当参数传(Registry 分发是 `npx @tencent-ai/codebuddy-code@<版本> --acp`)。 */
function launchesCodebuddyPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  return (
    /(^|[/@])@tencent-ai\/codebuddy-code(@|$|[-/])/.test(normalized) ||
    /(^|[/@])codebuddy-code(@|$|[-/])/.test(normalized) ||
    normalized === "codebuddy" ||
    normalized.startsWith("codebuddy@")
  );
}

export function isCodebuddyTarget(target: QuotaProbeTarget): boolean {
  if (target.provider.toLowerCase().includes("codebuddy")) return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (
    name === "codebuddy" ||
    name === "codebuddy.exe" ||
    name === "codebuddy.cmd" ||
    name === "codebuddy.js" ||
    name === "codebuddy-code" ||
    name === "codebuddy-code.exe"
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
    return rest.some(launchesCodebuddyPackage);
  }
  return false;
}

export interface CodebuddyAuth {
  readonly accessToken: string;
  readonly uid: string;
  readonly nickname: string | null;
  readonly domain: string;
}

/** 登录态文件的候选目录(桌面端/CLI 共用的 CodeBuddyExtension 数据目录)。 */
export function codebuddyAuthDirs(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
  home: string = homedir(),
): string[] {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    return [join(local, "CodeBuddyExtension", "Data", "Public", "auth")];
  }
  if (platform === "darwin") {
    return [
      join(home, "Library", "Application Support", "CodeBuddyExtension", "Data", "Public", "auth"),
    ];
  }
  const xdg = env.XDG_DATA_HOME ?? join(home, ".local", "share");
  return [join(xdg, "CodeBuddyExtension", "Data", "Public", "auth")];
}

export type CodebuddyAuthRead =
  | { readonly ok: true; readonly auth: CodebuddyAuth }
  | { readonly ok: false; readonly reason: string };

/** 读所有 `*.info` 登录态(按修改时间从新到旧),取第一份 token 还是明文的;没有就是没登录。 */
export function readCodebuddyAuth(dirs: ReadonlyArray<string>): CodebuddyAuthRead {
  const files: Array<{ readonly path: string; readonly mtime: number }> = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".info")) continue;
      const full = join(dir, name);
      try {
        const info = statSync(full);
        if (info.isFile()) files.push({ path: full, mtime: info.mtimeMs });
      } catch {
        // 单个文件读不到不影响其它候选
      }
    }
  }
  files.sort((left, right) => right.mtime - left.mtime);
  let encrypted = false;
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file.path, "utf8"));
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const account = isRecord(parsed["account"]) ? parsed["account"] : {};
    const auth = isRecord(parsed["auth"]) ? parsed["auth"] : {};
    const token = auth["accessToken"];
    // 桌面端新版本的 at-rest 信封,外部解不开
    if (token !== null && typeof token === "object") {
      encrypted = true;
      continue;
    }
    if (typeof token !== "string" || token === "") continue;
    return {
      ok: true,
      auth: {
        accessToken: token,
        uid: asString(account["uid"]) ?? "",
        nickname: asString(account["nickname"]),
        domain: asString(auth["domain"]) ?? "www.codebuddy.cn",
      },
    };
  }
  return {
    ok: false,
    reason: encrypted
      ? "CodeBuddy 登录态已被桌面端加密,请在终端运行 codebuddy 并重新登录一次。"
      : "找不到 CodeBuddy 登录态,请先在终端运行 codebuddy 并用 /login 登录。",
  };
}

/** 国际版账号(codebuddy.ai / workbuddy.ai 签发的 token)走 workbuddy.ai 网关,国内版走 copilot.tencent.com。 */
export function codebuddyBackend(domain: string): string {
  const host = domain.trim().toLowerCase();
  if (host.endsWith("workbuddy.ai") || host.endsWith("codebuddy.ai")) return INTL_BACKEND;
  return CN_BACKEND;
}

/** 网页版用量页。 */
export function codebuddyConsoleUrl(domain: string): string {
  const host = domain.trim().toLowerCase();
  if (host.endsWith("workbuddy.ai") || host.endsWith("codebuddy.ai"))
    return "https://www.workbuddy.ai/profile/usage";
  return "https://www.codebuddy.cn/profile/usage";
}

/** billing 请求头(与官方 CLI 一致的指纹)。 */
export function codebuddyBillingHeaders(auth: CodebuddyAuth): Record<string, string> {
  const origin = codebuddyBackend(auth.domain);
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Product": "SaaS",
    "User-Agent": `CLI/${CLI_VERSION} CodeBuddy/${CLI_VERSION}`,
    Origin: origin,
    Referer: `${origin}/`,
    Authorization: `Bearer ${auth.accessToken}`,
  };
  if (auth.uid !== "") headers["X-User-Id"] = auth.uid;
  headers["X-No-Enterprise-Id"] = "1";
  headers["X-No-Department-Info"] = "1";
  return headers;
}

/** `2026-12-31 23:59:59` / 毫秒(或秒)时间戳 统一成秒级时间戳;`9999…` 哨兵和空串是 0(永不过期)。 */
export function toEpochSeconds(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value > 1e12 ? value / 1000 : value);
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "" || text.startsWith("9999")) return 0;
    if (/^\d+$/.test(text)) {
      const numeric = Number(text);
      return Math.floor(numeric > 1e12 ? numeric / 1000 : numeric);
    }
    const parsed = Date.parse(text.replace(" ", "T"));
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
  }
  return 0;
}

export interface CodebuddyPackage {
  readonly name: string;
  readonly product: string;
  readonly subProduct: string;
  readonly unit: string;
  readonly remaining: number;
  readonly used: number;
  readonly size: number;
  /** 秒级到期时间;0 = 不知道(永不过期)。 */
  readonly expireAt: number;
  readonly expired: boolean;
}

/** 把一个 `Accounts[]` 元素压成统一的形状(字段名有多套历史命名,逐个兜底)。 */
export function readCodebuddyPackage(
  item: Record<string, unknown>,
  nowSec: number,
): CodebuddyPackage {
  const expireAt = toEpochSeconds(
    item["CycleEndTime"] ?? item["DeductionEndTime"] ?? item["ExpiredTime"],
  );
  const remaining =
    asNumber(item["CycleCapacityRemainPrecise"]) ??
    asNumber(item["CycleCapacityRemain"]) ??
    asNumber(item["CapacityRemainPrecise"]) ??
    asNumber(item["CapacityRemain"]) ??
    0;
  const size =
    asNumber(item["CycleCapacitySizePrecise"]) ??
    asNumber(item["CycleCapacitySize"]) ??
    asNumber(item["CapacitySizePrecise"]) ??
    asNumber(item["CapacitySize"]) ??
    0;
  const used =
    asNumber(item["CycleCapacityUsedPrecise"]) ??
    asNumber(item["CycleCapacityUsed"]) ??
    asNumber(item["CapacityUsedPrecise"]) ??
    asNumber(item["CapacityUsed"]) ??
    0;
  return {
    name: asString(item["PackageName"]) ?? asString(item["DealName"]) ?? "额度包",
    product: asString(item["ProductName"]) ?? "",
    subProduct: asString(item["SubProductName"]) ?? "",
    unit: asString(item["CapacityUnit"]) ?? asString(item["OriginUnit"]) ?? "credits",
    remaining: round2(remaining),
    used: round2(used),
    size: round2(size),
    expireAt,
    expired: expireAt > 0 && expireAt < nowSec,
  };
}

/** 从 `{code,msg,data:{Response:{Data:{Accounts:[]}}}}` 信封里拆出额度包列表。 */
export function codebuddyAccountsOf(body: unknown): ReadonlyArray<Record<string, unknown>> {
  if (!isRecord(body)) return [];
  const data = isRecord(body["data"]) ? body["data"] : body;
  const response = isRecord(data["Response"]) ? data["Response"] : data;
  const inner = isRecord(response["Data"]) ? response["Data"] : response;
  const accounts = inner["Accounts"];
  if (!Array.isArray(accounts)) return [];
  return accounts.filter(isRecord);
}

export interface CodebuddyResourceView {
  readonly packages: ReadonlyArray<CodebuddyPackage>;
  readonly nickname: string | null;
  readonly domain: string;
}

/** 额度包列表换成额度快照:合计剩余进 `credits`,每个包是 `extra` 里一个窗口(到期时间当重置时间)。 */
export function parseCodebuddyQuota(
  agentId: string,
  provider: string,
  view: CodebuddyResourceView,
  checkedAt: number,
): AgentQuotaSnapshot {
  // 未过期的在前,再按到期时间从近到远、剩余从多到少
  const packages = [...view.packages].sort((left, right) => {
    if (left.expired !== right.expired) return left.expired ? 1 : -1;
    const leftAt = left.expireAt > 0 ? left.expireAt : Number.MAX_SAFE_INTEGER;
    const rightAt = right.expireAt > 0 ? right.expireAt : Number.MAX_SAFE_INTEGER;
    if (leftAt !== rightAt) return leftAt - rightAt;
    return right.remaining - left.remaining;
  });
  const active = packages.filter((item) => !item.expired);
  const total = round2(active.reduce((sum, item) => sum + item.remaining, 0));
  // 显示单位跟剩余最多的那个包走(主包)
  const biggest = active.reduce<CodebuddyPackage | null>(
    (best, item) => (best === null || item.remaining > best.remaining ? item : best),
    null,
  );
  const unit = biggest?.unit ?? "credits";
  const credits: QuotaCredits = {
    hasCredits: total > 0,
    unlimited: false,
    balance: `${total} ${unit}`,
  };
  const extra: QuotaWindow[] = packages.map((item) => ({
    usedPercent:
      item.size > 0 ? clampPercent((item.used / item.size) * 100) : item.remaining > 0 ? 0 : 100,
    windowDurationMins: null,
    resetsAt: item.expireAt > 0 ? item.expireAt : null,
    label: item.expired ? `${item.name}（已过期）` : item.name,
    used: item.used,
    limit: item.size > 0 ? item.size : null,
  }));
  const main = active[0];
  const planType =
    main === undefined
      ? null
      : [main.product, main.subProduct].filter((part) => part !== "").join(" ") || main.name;
  return {
    agentId,
    provider,
    status: "ok",
    accountType: packages.length > 0 ? "subscription" : "unknown",
    ...(planType === null || planType === "" ? {} : { planType }),
    primary: null,
    secondary: null,
    extra,
    workspace: { name: view.nickname, url: codebuddyConsoleUrl(view.domain) },
    credits,
    checkedAt,
  };
}

export interface CreateCodebuddyQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 显式指定登录态目录(测试用);默认按平台找 CodeBuddyExtension 的 auth 目录。 */
  readonly authDirs?: readonly string[] | undefined;
}

export function createCodebuddyQuotaProbe(options?: CreateCodebuddyQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  return {
    id: "codebuddy",
    matches: isCodebuddyTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      const fields = { agentId: target.agentId, provider: target.provider };
      const fail = (status: AgentQuotaSnapshot["status"], message: string): AgentQuotaSnapshot => ({
        ...fields,
        status,
        accountType: "unknown",
        checkedAt: Date.now(),
        message,
      });
      if (signal?.aborted === true) return fail("error", "Quota probe aborted.");
      const authRead = readCodebuddyAuth(options?.authDirs ?? codebuddyAuthDirs());
      if (!authRead.ok) return fail("unauthenticated", authRead.reason);
      const auth = authRead.auth;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const response = await fetchImpl(`${codebuddyBackend(auth.domain)}${RESOURCE_PATH}`, {
          method: "POST",
          headers: codebuddyBillingHeaders(auth),
          body: "{}",
          signal: controller.signal,
        });
        const text = (await response.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
        let body: unknown = null;
        try {
          body = text === "" ? null : JSON.parse(text);
        } catch {
          body = null;
        }
        if (response.status === 401 || response.status === 403)
          return fail("unauthenticated", "CodeBuddy 登录态已失效,请在终端重新登录。");
        if (response.status < 200 || response.status >= 300)
          return fail("error", `CodeBuddy billing request failed (HTTP ${response.status}).`);
        if (isRecord(body)) {
          const code = body["code"];
          if (code !== undefined && code !== null && code !== 0 && code !== "0") {
            const codeText =
              typeof code === "number" || typeof code === "string"
                ? String(code)
                : JSON.stringify(code);
            const message =
              asString(body["msg"]) ??
              asString(body["message"]) ??
              `CodeBuddy billing returned code=${codeText}.`;
            if (isAuthText(message)) return fail("unauthenticated", message);
            return fail("error", message);
          }
        }
        const packages = codebuddyAccountsOf(body).map((row) =>
          readCodebuddyPackage(row, Math.floor(Date.now() / 1000)),
        );
        return parseCodebuddyQuota(
          target.agentId,
          target.provider,
          { packages, nickname: auth.nickname, domain: auth.domain },
          Date.now(),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return fail("error", message);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

export const codebuddyQuotaProbe: QuotaProbe = createCodebuddyQuotaProbe();
