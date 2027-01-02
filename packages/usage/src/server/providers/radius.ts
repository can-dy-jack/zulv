import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// pi 里登录的 Radius(Earendil 的模型订阅)的额度:会员当月的额度和组织的按量余额,走网关公开的
// 只读接口(`/v1/openapi.json`):`/v1/context` 给出凭据所属的组织和成员,再读
// `billing/membership` 和 `billing/balance`。
//
// 凭据只读不写:OAuth 令牌直接读 pi 的 auth.json,过期了不续(`pi auth print-bearer-token`
// 会续期并改写那个文件),让用户在 pi 里用一次。

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_GATEWAY = "https://radius.pi.dev";
const BILLING_URL = "https://radius.earendil.com/o/-/billing";

type Env = Readonly<Record<string, string | undefined>>;

type Credential =
  | { readonly kind: "token"; readonly token: string }
  | { readonly kind: "unusable"; readonly message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function gatewayUrl(env: Env): string {
  const value = env["PI_RADIUS_GATEWAY"] || DEFAULT_GATEWAY;
  return (/^https?:\/\//iu.test(value) ? value : `https://${value}`).replace(/\/+$/u, "");
}

function piAgentDir(env: Env, home: string): string {
  const dir = env["PI_CODING_AGENT_DIR"];
  if (!dir) return join(home, ".pi", "agent");
  return dir === "~" || dir.startsWith("~/") ? join(home, dir.slice(1)) : dir;
}

function storedEntry(env: Env, home: string): Record<string, unknown> | null {
  try {
    const file = join(piAgentDir(env, home), "auth.json");
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    const entry = isRecord(data) ? data["radius"] : undefined;
    return isRecord(entry) ? entry : null;
  } catch {
    return null;
  }
}

/** 这个实例的 Radius 凭据;pi 里没配 Radius 是 null。和 pi 一样,auth.json 里存的压过环境变量。 */
export function radiusCredential(env: Env, home = homedir(), now = Date.now()): Credential | null {
  const entry = storedEntry(env, home);
  if (entry?.["type"] === "oauth") {
    const token = asString(entry["access"]);
    if (token === null) return null;
    const issuer = asString(entry["gateway"]);
    if (issuer !== null && issuer !== new URL(gatewayUrl(env)).origin) {
      return { kind: "unusable", message: `This Radius sign-in is from ${issuer}.` };
    }
    const expires = asNumber(entry["expires"]);
    if (expires !== null && expires <= now) {
      return {
        kind: "unusable",
        message: "The Radius sign-in token has expired. Use pi once, then refresh.",
      };
    }
    return { kind: "token", token };
  }
  const stored = entry?.["type"] === "api_key" ? asString(entry["key"]) : null;
  if (stored !== null) {
    // pi 的 key 可以写成环境变量引用或 `!命令`;命令不替它执行
    const reference = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(stored)?.[1];
    const token = reference === undefined ? stored : env[reference];
    if (token === undefined || token === "" || token.startsWith("!")) {
      return { kind: "unusable", message: "zulv cannot resolve the Radius API key stored by pi." };
    }
    return { kind: "token", token };
  }
  const fromEnv = env["RADIUS_API_KEY"]?.trim();
  return fromEnv ? { kind: "token", token: fromEnv } : null;
}

function membershipWindow(seat: Record<string, unknown>, membership: unknown): QuotaWindow | null {
  const used = asNumber(seat["used"]);
  const allowance = asNumber(seat["allowance"]);
  if (used === null || allowance === null || allowance <= 0) return null;
  const end = isRecord(membership) ? asString(membership["current_period_end"]) : null;
  const resetsAt = end === null ? Number.NaN : Date.parse(end);
  return {
    id: "monthly",
    usedPercent: Math.min(100, Math.max(0, (used / allowance) * 100)),
    used: Math.round(used * 100) / 100,
    limit: allowance,
    unit: "usd",
    windowDurationMins: null,
    resetsAt: Number.isNaN(resetsAt) ? null : Math.floor(resetsAt / 1000),
  };
}

export function parseRadiusQuota(
  target: QuotaProbeTarget,
  responses: {
    readonly context: unknown;
    readonly membership: unknown;
    readonly balance: unknown;
  },
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId: target.agentId, provider: target.provider, checkedAt };
  const context = isRecord(responses.context) ? responses.context : {};
  const actor = isRecord(context["actor"]) ? context["actor"] : {};
  const organization = isRecord(context["organization"]) ? context["organization"] : {};
  const billing = isRecord(responses.membership) ? responses.membership : {};
  const seats = Array.isArray(billing["seats"]) ? billing["seats"] : [];
  const seat = seats.find(
    (item): item is Record<string, unknown> =>
      isRecord(item) && item["principal_id"] === actor["principal_id"],
  );
  const tiers = Array.isArray(billing["tiers"]) ? billing["tiers"] : [];
  const tier = tiers.find((item) => isRecord(item) && item["id"] === seat?.["tier"]);
  const tierName =
    seat === undefined
      ? null
      : ((isRecord(tier) ? asString(tier["label"]) : null) ?? asString(seat["tier"]));

  const balance = isRecord(responses.balance) ? responses.balance["balance"] : null;
  const available = isRecord(balance) ? asNumber(balance["available"]) : null;
  // 有会员但没开"用完后按量付费"时,组织余额对这个人不可用,显示出来会被当成还能接着用
  const balanceUsable = seat === undefined || billing["plan_overflow_enabled"] === true;
  const credits: QuotaCredits | null =
    available === null || !balanceUsable
      ? null
      : {
          hasCredits: true,
          unlimited: false,
          balance: `$${Math.max(0, available).toFixed(2)}`,
          kind: "money",
        };
  const primary = seat === undefined ? null : membershipWindow(seat, billing["membership"]);

  if (primary === null && credits === null) {
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: "Radius did not report any membership usage or balance.",
    };
  }
  return {
    ...base,
    status: "ok",
    accountType: seat === undefined ? "unknown" : "subscription",
    planType: tierName === null ? "Radius" : `Radius ${tierName}`,
    primary,
    secondary: null,
    credits,
    workspace: { name: asString(organization["name"]), url: BILLING_URL },
  };
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Radius billing request failed (HTTP ${status}).`);
    this.status = status;
  }
}

export interface CreateRadiusQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly home?: string | undefined;
}

export function createRadiusQuotaProbe(options?: CreateRadiusQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const home = options?.home ?? homedir();
  const envOf = (target: QuotaProbeTarget): Env => ({ ...process.env, ...target.env });

  return {
    id: "radius",
    // 只认配了 Radius 的 pi:别的 pi 用户不该在额度里多出一张"不支持"的卡片
    matches: (target) => target.provider === "pi" && radiusCredential(envOf(target), home) !== null,
    probe: async (target, signal) => {
      const env = envOf(target);
      const failed = (status: "error" | "unauthenticated", message: string) => ({
        agentId: target.agentId,
        provider: target.provider,
        status,
        accountType: "unknown" as const,
        checkedAt: Date.now(),
        message,
      });
      const credential = radiusCredential(env, home);
      if (credential === null) return failed("unauthenticated", "pi is not signed in to Radius.");
      if (credential.kind === "unusable") return failed("error", credential.message);

      const timeout = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
      const gateway = gatewayUrl(env);
      const get = async (path: string): Promise<unknown> => {
        const response = await fetchImpl(`${gateway}${path}`, {
          headers: { authorization: `Bearer ${credential.token}`, accept: "application/json" },
          signal: requestSignal,
        });
        if (!response.ok) throw new HttpError(response.status);
        return response.json();
      };

      try {
        const context = await get("/v1/context");
        const organization = isRecord(context) ? context["organization"] : null;
        const id = isRecord(organization) ? asString(organization["id"]) : null;
        if (id === null) return failed("error", "Radius did not report an organization.");
        const root = `/v1/organizations/${encodeURIComponent(id)}/billing`;
        const [membership, balance] = await Promise.all([
          get(`${root}/membership`),
          get(`${root}/balance`),
        ]);
        return parseRadiusQuota(target, { context, membership, balance }, Date.now());
      } catch (error) {
        if (error instanceof HttpError && error.status === 401) {
          return failed("unauthenticated", "Radius rejected the sign-in. Sign in again in pi.");
        }
        return failed("error", error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export const radiusQuotaProbe: QuotaProbe = createRadiusQuotaProbe();
