import type { AgentQuotaSnapshot, QuotaWindow } from "@zulv/contracts";

export type UsageLevel = "normal" | "warn" | "high";

export const barLevel = (usedPercent: number): UsageLevel =>
  usedPercent >= 95 ? "high" : usedPercent >= 80 ? "warn" : "normal";

export interface QuotaSummary {
  /** 按钮上显示的一小段:最紧的那个窗口还剩百分之几,没有窗口就用余额。 */
  readonly kind: "remaining" | "balance";
  /** `remaining` 是百分数(0–100);`balance` 是已经格式化好的余额。 */
  readonly percent?: number;
  readonly balance?: string;
  readonly level: UsageLevel;
  /** 窗口额度已经用完、显示的是还能接着用的余额(赠送 / 附加点数、按量余额)。 */
  readonly windowExhausted?: boolean;
}

const used = (window: QuotaWindow): number =>
  Math.min(100, Math.max(0, Math.round(window.usedPercent)));

/** 取出快照里的全部额度窗口（主、次、其余按顺序排列）。 */
export function quotaWindows(quota: AgentQuotaSnapshot | null): QuotaWindow[] {
  if (quota === null || quota.status !== "ok") return [];
  return [quota.primary, quota.secondary, ...(quota.extra ?? [])].filter(
    (window): window is QuotaWindow => window !== undefined && window !== null,
  );
}

const isBonus = (window: QuotaWindow): boolean => window.bonus === true;

/**
 * 找出最紧的那个窗口：主、次窗口里用得最多的那个（没有主次窗口时看其余窗口）。
 * 套餐之外的点数池(`bonus`)不是限制,不参与。
 */
export function tightestQuotaWindow(quota: AgentQuotaSnapshot | null): QuotaWindow | null {
  if (quota === null || quota.status !== "ok") return null;
  const main = [quota.primary, quota.secondary].filter(
    (window): window is QuotaWindow => window !== undefined && window !== null && !isBonus(window),
  );
  const windows = main.length > 0 ? main : (quota.extra ?? []).filter((window) => !isBonus(window));
  return windows.reduce<QuotaWindow | null>(
    (best, window) => (best === null || used(window) > used(best) ? window : best),
    null,
  );
}

/** 各个点数池(`bonus`)还剩多少点的合计;没有带数量的点数池是 null。 */
export function bonusRemaining(quota: AgentQuotaSnapshot | null): number | null {
  let total: number | null = null;
  for (const window of quotaWindows(quota)) {
    if (!isBonus(window) || window.used == null || window.limit == null) continue;
    total = (total ?? 0) + Math.max(0, window.limit - window.used);
  }
  return total;
}

const formatPoints = (value: number): string => String(Number(value.toFixed(2)));

/** 余额里还有没有能用的:不限量算有;认得出数字的(`10475`、`$0.47`、`¥110.00 / $5.00`)要有一个大于 0;认不出的当有。 */
function hasUsableBalance(quota: AgentQuotaSnapshot): boolean {
  const credits = quota.credits;
  if (credits === null || credits === undefined || !credits.hasCredits) return false;
  if (credits.unlimited) return true;
  const balance = credits.balance?.trim() ?? "";
  if (balance === "") return false;
  const amounts = [...balance.matchAll(/\d[\d,]*(?:\.\d+)?|\.\d+/g)].map((match) =>
    Number(match[0].replace(/,/g, "")),
  );
  return amounts.length === 0 || amounts.some((amount) => amount > 0);
}

/**
 * 对话右上角"用量"按钮上的概要:主、次窗口里用得最多的那个还剩多少(没有主次窗口时看其余窗口);
 * 那个窗口用完了但还有能接着用的(Kiro 的赠送点数 / 加购包合计,Codex 的附加点数、按量余额),
 * 就显示还剩多少,不显示 0%;一个窗口都没有也退回这些;什么都没有(没登录、查失败、API Key)就没有概要。
 */
export function quotaSummary(quota: AgentQuotaSnapshot | null): QuotaSummary | null {
  if (quota === null || quota.status !== "ok") return null;
  const tightest = tightestQuotaWindow(quota);
  const pools = bonusRemaining(quota);
  const balance = quota.credits?.hasCredits === true ? (quota.credits.balance ?? null) : null;
  if (tightest !== null) {
    const percent = 100 - used(tightest);
    const exhausted = percent <= 0 || tightest.limited === true;
    if (exhausted && pools !== null && pools > 0) {
      return {
        kind: "balance",
        balance: formatPoints(pools),
        level: "warn",
        windowExhausted: true,
      };
    }
    if (exhausted && balance !== null && hasUsableBalance(quota)) {
      return { kind: "balance", balance, level: "warn", windowExhausted: true };
    }
    return {
      kind: "remaining",
      percent,
      level: tightest.limited === true ? "high" : barLevel(100 - percent),
    };
  }
  if (pools !== null && (pools > 0 || balance === null)) {
    return { kind: "balance", balance: formatPoints(pools), level: pools > 0 ? "normal" : "high" };
  }
  return balance === null ? null : { kind: "balance", balance, level: "normal" };
}
