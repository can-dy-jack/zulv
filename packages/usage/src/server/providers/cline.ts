import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Cline 没有可编程的用量接口:CLI 里没有 usage / balance 子命令(`cline config --json` 也不带这些),
// ACP 侧既没有额度方法(`account/read`、`_cline/usage` 之类一律 -32601),回合里也从不发
// `usage_update`。数字只有它自己的账号接口给:`https://api.cline.bot/api/v1/*`,Bearer 认
// dashboard 上建的 API Key(app.cline.bot → Account → API Keys),也认 OAuth 的 accessToken。
// 这里只用前者:key 由用户填在 Provider 实例的环境变量 `CLINE_API_KEY` 里,不过期、不写任何文件
// (OAuth 令牌只有 60 分钟寿命,要续期就得改 cline 自己的 providers.json,不值得)。
//
// 两个账号形态:
// - 按量付费(Cline usage-billing):`GET /users/{id}/balance` 是唯一的口径,金额是**微美元**
//   (`467854` = $0.4679;同一套接口的 `creditsUsed` 也是微美元)。没有窗口、没有重置时间。
// - ClinePass(`GET /users/me/plan` 有值):`GET /users/me/plan/usage-limits` 给 5 小时 / 每周 /
//   每月三个窗口的已用百分比和重置时间,上限金额在套餐的 `featureLimits.inferenceCapThreshold` 里。
//   没有订阅的账号这两个接口都是 404 `no plan history found for user`。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64 * 1024;
const API_BASE = "https://api.cline.bot";
const USAGE_URL = "https://app.cline.bot/dashboard/account?tab=credits";
/** 用户在 Provider 的环境变量里填这把 key(与 cline 自己认的 `CLINE_API_KEY` 同名)。 */
const API_KEY_ENV = "CLINE_API_KEY";
/** 金额都是百万分之一美元。 */
const MICRO_USD = 1_000_000;

type Env = Readonly<Record<string, string | undefined>>;

/**
 * ClinePass 的三个窗口:接口给的 `type` → 界面的窗口 id、窗口长度、套餐里对应的上限字段。
 * 数组顺序就是展示顺序(5 小时 → 每周 → 每月)。
 */
const PLAN_WINDOWS = [
  {
    type: "five_hour",
    id: "clineFiveHour",
    windowDurationMins: 300,
    cap: "last5HoursUsageCostUSDPerUser",
  },
  {
    type: "weekly",
    id: "clineWeekly",
    windowDurationMins: 10_080,
    cap: "last7daysUsageCostUSDPerUser",
  },
  {
    type: "monthly",
    id: "clineMonthly",
    windowDurationMins: 43_200,
    cap: "last30daysUsageCostUSDPerUser",
  },
] as const;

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

/** npx / node / bun 启动器把 cline 包当参数传(Registry 分发是 `npx cline@<版本> --acp`)。 */
function launchesClinePackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  if (normalized === "cline" || normalized.startsWith("cline@")) return true;
  // 打包/直装:…/node_modules/cline/dist/index.js、<tools>/registry-cline/<版本>/…
  return (
    /(^|\/)node_modules\/cline\//.test(normalized) || /(^|\/)registry-cline\//.test(normalized)
  );
}

export function isClineTarget(target: QuotaProbeTarget): boolean {
  if (target.provider === "cline") return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (name === "cline" || name === "cline.exe" || name === "cline.cmd" || name === "cline.js")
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
    return rest.some(launchesClinePackage);
  }
  return false;
}

/** dashboard 上建的 API Key;没有就是 null(不读 cline 自己的 OAuth 令牌)。 */
export function clineApiKey(env: Env): string | null {
  const raw = env[API_KEY_ENV];
  return raw === undefined || raw.trim() === "" ? null : raw.trim();
}

/** 微美元换成界面上的 `$0.4679`(dashboard 就是 4 位小数)。 */
export function formatMicroUsd(value: number): string {
  return `$${(value / MICRO_USD).toFixed(4)}`;
}

interface ClineAccount {
  readonly email: string | null;
  /** 当前停在组织账号上时那个组织;个人账号是 null。 */
  readonly organization: { readonly id: string; readonly name: string | null } | null;
}

/** `/users/me` 的 `data` 换成账号标签和当前组织。 */
function accountOf(user: unknown): ClineAccount {
  const record = isRecord(user) ? user : {};
  const organizations = Array.isArray(record["organizations"]) ? record["organizations"] : [];
  const active = organizations.find((entry) => isRecord(entry) && entry["active"] === true);
  const id = isRecord(active) ? asString(active["organizationId"]) : null;
  return {
    email: asString(record["email"]),
    organization: isRecord(active) && id !== null ? { id, name: asString(active["name"]) } : null,
  };
}

/** ClinePass 套餐名;没有订阅(或已停用)是 null。 */
function planNameOf(plan: unknown): string | null {
  if (!isRecord(plan)) return null;
  const spec = isRecord(plan["plan"]) ? plan["plan"] : null;
  if (plan["isActive"] === false || spec?.["isActive"] === false) return null;
  return asString(spec?.["displayName"]) ?? asString(spec?.["name"]) ?? "ClinePass";
}

/** 套餐里某个窗口的花费上限(美元 / 用户);接口没给就是 null。 */
function planCapOf(plan: unknown, field: string): number | null {
  if (!isRecord(plan)) return null;
  const spec = isRecord(plan["plan"]) ? plan["plan"] : null;
  const entitlements = isRecord(spec?.["entitlements"]) ? spec["entitlements"] : null;
  const pass = isRecord(entitlements?.["cline_pass"]) ? entitlements["cline_pass"] : null;
  const features = isRecord(plan["featureLimits"]) ? plan["featureLimits"] : null;
  // 上限在 `plan.plan.entitlements.cline_pass.inferenceCapThreshold`;结构换了也认顶层的
  // `featureLimits.inferenceCapThreshold`,都读不到就只画百分比
  for (const threshold of [pass?.["inferenceCapThreshold"], features?.["inferenceCapThreshold"]]) {
    const cap = asNumber(isRecord(threshold) ? threshold[field] : undefined);
    if (cap !== null && cap > 0) return cap;
  }
  return null;
}

function resetEpochOf(entry: Record<string, unknown>): number | null {
  const text = asString(entry["resetsAt"]);
  if (text === null) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

const clampPercent = (value: number | null): number => Math.min(100, Math.max(0, value ?? 0));

/** `/users/me/plan/usage-limits` 换成窗口;上限金额从套餐里补,补不到就只画百分比。 */
export function planWindowsOf(limits: unknown, plan: unknown): QuotaWindow[] {
  const list = isRecord(limits) && Array.isArray(limits["limits"]) ? limits["limits"] : [];
  const windows: QuotaWindow[] = [];
  for (const known of PLAN_WINDOWS) {
    const entry = list.find((item) => isRecord(item) && item["type"] === known.type);
    if (!isRecord(entry)) continue;
    const usedPercent = clampPercent(asNumber(entry["percentUsed"]));
    const cap = planCapOf(plan, known.cap);
    windows.push({
      usedPercent,
      windowDurationMins: known.windowDurationMins,
      resetsAt: resetEpochOf(entry),
      id: known.id,
      ...(cap === null
        ? {}
        : {
            used: Math.round(((usedPercent / 100) * cap + Number.EPSILON) * 100) / 100,
            limit: cap,
            unit: "usd" as const,
          }),
      ...(usedPercent >= 100 ? { limited: true } : {}),
    });
  }
  // 不认识的窗口类型照样列出来:只给百分比和重置时间,名字用接口自己那个词
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const type = asString(entry["type"]);
    if (type === null || PLAN_WINDOWS.some((known) => known.type === type)) continue;
    const usedPercent = clampPercent(asNumber(entry["percentUsed"]));
    windows.push({
      usedPercent,
      windowDurationMins: null,
      resetsAt: resetEpochOf(entry),
      label: type,
      ...(usedPercent >= 100 ? { limited: true } : {}),
    });
  }
  return windows;
}

export interface ClineAccountData {
  /** `GET /api/v1/users/me` 的 `data`。 */
  readonly user: unknown;
  /** `GET /api/v1/users/{id}/balance` 的 `data`;拿不到是 null。 */
  readonly balance: unknown;
  /** 当前组织的余额(有组织时优先于个人余额);没有是 null。 */
  readonly organizationBalance?: unknown;
  /** `GET /api/v1/users/me/plan` 的 `data`;没有订阅是 null。 */
  readonly plan: unknown;
  /** `GET /api/v1/users/me/plan/usage-limits` 的 `data`;没有订阅是 null。 */
  readonly limits: unknown;
}

/** 账号数据换成额度快照:有订阅时是三个窗口,按量付费时只有余额。 */
export function parseClineQuota(
  agentId: string,
  provider: string,
  data: ClineAccountData,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  const { email, organization } = accountOf(data.user);
  const balanceOf = (value: unknown): number | null =>
    asNumber(isRecord(value) ? value["balance"] : undefined);
  const money = balanceOf(data.organizationBalance) ?? balanceOf(data.balance);
  const planType = planNameOf(data.plan);
  const windows = planWindowsOf(data.limits, data.plan);
  const accountType = planType === null ? "unknown" : "subscription";
  if (money === null && windows.length === 0) {
    return {
      ...base,
      status: "unsupported",
      accountType,
      message: "Cline did not report a balance or usage limits for this API key.",
    };
  }
  // 余额是钱,有钱没钱都显示(与 DeepSeek 一样 `hasCredits` 恒为真):用完时自然写 0
  const credits: QuotaCredits | null =
    money === null
      ? null
      : { hasCredits: true, unlimited: false, balance: formatMicroUsd(money), kind: "money" };
  return {
    ...base,
    status: "ok",
    accountType,
    ...(planType === null ? {} : { planType }),
    ...(email === null ? {} : { email }),
    primary: windows[0] ?? null,
    secondary: windows[1] ?? null,
    ...(windows.length > 2 ? { extra: windows.slice(2) } : {}),
    credits,
    workspace: { name: organization?.name ?? email, url: USAGE_URL },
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
  "No Cline API key on the server. Create one at app.cline.bot → Account → API Keys, then set CLINE_API_KEY in this provider's environment variables.";

const REJECTED =
  "Cline rejected the API key. Create a new key at app.cline.bot → Account → API Keys and update CLINE_API_KEY.";

/** 一个只读请求的结果:非 2xx 也带 body,让调用方自己判断(套餐接口 404 是正常情况)。 */
interface ApiReply {
  readonly status: number;
  readonly body: unknown;
}

export interface CreateClineQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的实现(测试用);默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** API 根地址(测试用);默认 `https://api.cline.bot`。 */
  readonly apiBase?: string | undefined;
}

export function createClineQuotaProbe(options?: CreateClineQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const apiBase = (options?.apiBase ?? API_BASE).replace(/\/+$/, "");

  return {
    id: "cline",
    matches: isClineTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      // 用函数读,免得 TS 在 `catch` 里把 `signal.aborted` 收窄成 `false`
      const aborted = () => signal?.aborted === true;
      if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
      const key = clineApiKey({ ...process.env, ...target.env });
      if (key === null) return errorSnapshot(target, "unauthenticated", NOT_SIGNED_IN);

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });

      const get = async (path: string): Promise<ApiReply> => {
        const response = await fetchImpl(`${apiBase}${path}`, {
          method: "GET",
          headers: { authorization: `Bearer ${key}`, accept: "application/json" },
          signal: controller.signal,
        });
        const text = (await response.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
        let body: unknown = null;
        try {
          body = text === "" ? null : JSON.parse(text);
        } catch {
          body = null;
        }
        return { status: response.status, body };
      };
      /** 接口都是 `{success, data}`,取 `data`;错误体里也可能是 `data: null`。 */
      const payload = (reply: ApiReply): unknown =>
        isRecord(reply.body) && "data" in reply.body ? reply.body["data"] : null;

      try {
        // 账号先问:key 不对(401)就不用再打后面的接口,id 后面查余额要用
        const me = await get("/api/v1/users/me");
        if (me.status === 401 || me.status === 403)
          return errorSnapshot(target, "unauthenticated", REJECTED);
        if (me.status < 200 || me.status >= 300)
          return errorSnapshot(
            target,
            "error",
            `Cline account request failed (HTTP ${me.status}).`,
          );
        const user = payload(me);
        const { organization } = accountOf(user);
        const userId = asString(isRecord(user) ? user["id"] : undefined);
        if (userId === null)
          return errorSnapshot(target, "error", "Unexpected Cline account response.");

        // 余额、套餐、窗口一起问;没有订阅时套餐那两个是 404,不算错误
        const [balance, plan, limits, organizationBalance] = await Promise.all([
          get(`/api/v1/users/${encodeURIComponent(userId)}/balance`),
          get("/api/v1/users/me/plan"),
          get("/api/v1/users/me/plan/usage-limits"),
          organization === null
            ? Promise.resolve<ApiReply>({ status: 404, body: null })
            : get(`/api/v1/organizations/${encodeURIComponent(organization.id)}/balance`),
        ]);
        const replies = [balance, plan, limits, organizationBalance];
        if (replies.some((reply) => reply.status === 401 || reply.status === 403))
          return errorSnapshot(target, "unauthenticated", REJECTED);
        const failed = replies.find((reply) => reply.status >= 500);
        if (failed !== undefined || balance.status < 200 || balance.status >= 300) {
          const status = failed?.status ?? balance.status;
          return errorSnapshot(target, "error", `Cline usage request failed (HTTP ${status}).`);
        }
        return parseClineQuota(
          target.agentId,
          target.provider,
          {
            user,
            balance: payload(balance),
            organizationBalance: payload(organizationBalance),
            plan: payload(plan),
            limits: payload(limits),
          },
          Date.now(),
        );
      } catch (error) {
        if (aborted()) return errorSnapshot(target, "error", "Quota probe aborted.");
        return errorSnapshot(
          target,
          "error",
          timedOut
            ? `Cline account request timed out after ${timeoutMs}ms.`
            : error instanceof Error
              ? error.message
              : String(error),
        );
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

export const clineQuotaProbe: QuotaProbe = createClineQuotaProbe();
