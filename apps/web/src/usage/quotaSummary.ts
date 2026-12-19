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

/** 找出最紧的那个窗口：主、次窗口里用得最多的那个（没有主次窗口时看其余窗口）。 */
export function tightestQuotaWindow(quota: AgentQuotaSnapshot | null): QuotaWindow | null {
  if (quota === null || quota.status !== "ok") return null;
  const main = [quota.primary, quota.secondary].filter(
    (window): window is QuotaWindow => window !== undefined && window !== null,
  );
  const windows = main.length > 0 ? main : (quota.extra ?? []);
  return windows.reduce<QuotaWindow | null>(
    (best, window) => (best === null || used(window) > used(best) ? window : best),
    null,
  );
}

/**
 * 对话右上角"用量"按钮上的概要:主、次窗口里用得最多的那个还剩多少(没有主次窗口时看其余窗口);
 * 一个窗口都没有就退回余额;什么都没有(没登录、查失败、API Key)就没有概要。
 */
export function quotaSummary(quota: AgentQuotaSnapshot | null): QuotaSummary | null {
  if (quota === null || quota.status !== "ok") return null;
  const tightest = tightestQuotaWindow(quota);
  if (tightest !== null) {
    const percent = 100 - used(tightest);
    return {
      kind: "remaining",
      percent,
      level: tightest.limited === true ? "high" : barLevel(100 - percent),
    };
  }
  const balance = quota.credits?.hasCredits === true ? quota.credits.balance : null;
  return balance === null || balance === undefined
    ? null
    : { kind: "balance", balance, level: "normal" };
}
