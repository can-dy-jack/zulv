import type { QuotaWindow, QuotaWindowId } from "@zulv/contracts";

export type TrayMeterTone = "normal" | "warn" | "low";

export interface TrayWindowFallbackLabels {
  readonly plan: string;
  readonly addon: string;
  readonly budget: string;
  readonly onDemand: string;
  readonly quota: string;
}

const FIXED_WINDOW_LABELS: Partial<Record<QuotaWindowId, string>> = {
  antigravityGeminiRolling: "Gemini · 5h",
  antigravityGeminiWeekly: "Gemini · 7d",
  antigravityThirdPartyRolling: "Claude · 5h",
  antigravityThirdPartyWeekly: "Claude · 7d",
  copilotPremium: "Premium",
  copilotChat: "Chat",
  copilotCompletions: "Completions",
  clineFiveHour: "5h",
  clineWeekly: "7d",
  clineMonthly: "30d",
  kimiFiveHour: "5h",
  kimiWeekly: "7d",
  kimiMonthTotal: "30d",
  kimiMonthCode: "30d · Coding",
  minimaxFiveHour: "5h",
  minimaxWeekly: "7d",
  glmFiveHour: "5h",
  glmWeekly: "7d",
  glmMonthly: "30d",
  factoryFiveHour: "5h",
  factoryWeekly: "7d",
  factoryMonthly: "30d",
  factoryCoreFiveHour: "Core · 5h",
  factoryCoreWeekly: "Core · 7d",
  factoryCoreMonthly: "Core · 30d",
  claudeFiveHour: "5h",
  claudeWeekly: "7d",
  claudeExtraUsage: "Extra",
  ompPassFiveHour: "5h",
  ompPassWeekly: "7d",
  ompPassMedia: "30d · Media",
  goRolling: "Go · 5h",
  goWeekly: "Go · 7d",
  goMonthly: "Go · 30d",
  monthly: "30d",
};

/** 套餐名精简展示：去掉与 Agent 重名的前缀，小写单词首字母大写（`plus` → `Plus`）。 */
export function formatTrayPlan(
  planType: string | null | undefined,
  agentName: string,
): string | null {
  if (planType === undefined || planType === null) return null;
  let text = planType.trim();
  if (text === "") return null;

  const prefix = `${agentName.trim().toLowerCase()} `;
  if (prefix.length > 1 && text.toLowerCase().startsWith(prefix)) {
    text = text.slice(prefix.length).trim();
    if (text.toLowerCase().startsWith("for ")) text = text.slice(4).trim();
  }
  if (text === "") return null;
  if (text.toLowerCase() === "api") return "API";
  if (/^[a-z]+$/.test(text)) return `${text[0]!.toUpperCase()}${text.slice(1)}`;
  return text;
}

/** 紧凑窗口名：`5h`、`7d`、`30d`、`Gemini · 5h`、`Premium`，避免重复提供商名字和“窗口”二字。 */
export function formatTrayWindowLabel(
  win: QuotaWindow,
  fallbacks: TrayWindowFallbackLabels,
): string {
  if (win.id !== undefined) {
    const fixed = FIXED_WINDOW_LABELS[win.id];
    if (fixed !== undefined) return fixed;
    if (win.id === "qoderPlan") return fallbacks.plan;
    if (win.id === "qoderAddon") {
      return win.label !== undefined && win.label !== null && win.label.trim() !== ""
        ? win.label.trim()
        : fallbacks.addon;
    }
    if (win.id === "claudeModelWeekly") {
      const model = win.label?.trim() ?? "";
      return model === "" ? "7d" : `${model} · 7d`;
    }
    if (win.id === "budget") return fallbacks.budget;
    if (win.id === "onDemand") return fallbacks.onDemand;
  }
  if (win.label !== undefined && win.label !== null && win.label.trim() !== "") {
    return win.label.trim();
  }
  const mins = win.windowDurationMins;
  if (mins !== null && mins > 0) {
    if (mins >= 1440 && mins % 1440 === 0) return `${mins / 1440}d`;
    if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
    return `${mins}m`;
  }
  return fallbacks.quota;
}

/** 距重置剩余时长：`2d 14h`、`1h 8m`、`57m`；已过期返回空串。 */
export function formatTrayCountdown(resetsAtSec: number, nowMs = Date.now()): string {
  const diffMs = resetsAtSec * 1000 - nowMs;
  if (diffMs <= 0) return "";
  const totalMins = Math.max(1, Math.floor(diffMs / 60_000));
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

function formatCompactNumber(value: number, decimals: number): string {
  const fixed = value.toFixed(decimals);
  return decimals > 0 ? fixed.replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1") : fixed;
}

function formatCompactQuantity(value: number, unit?: "usd"): string {
  if (unit === "usd") return `$${formatCompactNumber(value, value >= 100 ? 0 : 1)}`;
  if (value >= 1000) return `${formatCompactNumber(value / 1000, 1)}k`;
  return Number.isInteger(value) ? String(value) : formatCompactNumber(value, 1);
}

/** 按点数/金额计的窗口显示 `剩余/总量`（如 `20k/20k`、`297/300`、`$24.5/$30`）。 */
export function formatTrayAmountPair(used: number, limit: number, unit?: "usd"): string {
  const remaining = Math.max(0, limit - used);
  return `${formatCompactQuantity(remaining, unit)}/${formatCompactQuantity(limit, unit)}`;
}

/** 窗口中间辅助列：有具体额度池数量时优先显示 `剩余/总量`，否则显示重置倒计时。 */
export function formatTrayWindowDetail(win: QuotaWindow, nowMs = Date.now()): string {
  if (
    win.used !== undefined &&
    win.used !== null &&
    win.limit !== undefined &&
    win.limit !== null &&
    win.limit > 0
  ) {
    return formatTrayAmountPair(win.used, win.limit, win.unit);
  }
  if (win.resetsAt !== null) return formatTrayCountdown(win.resetsAt, nowMs);
  return "";
}

/** 剩余百分比（0..100）。 */
export function trayWindowRemaining(win: QuotaWindow): number {
  const used = Math.min(100, Math.max(0, Math.round(win.usedPercent)));
  return Math.max(0, 100 - used);
}

/** 剩余进度条与百分比的告警档位：剩余 <= 10% 或已限流为红色 low，<= 20% 为橙色 warn。 */
export function trayWindowTone(win: QuotaWindow): TrayMeterTone {
  if (win.limited === true) return "low";
  const remaining = trayWindowRemaining(win);
  if (remaining <= 10) return "low";
  if (remaining <= 20) return "warn";
  return "normal";
}
