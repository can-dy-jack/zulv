import type {
  ContextBreakdown,
  ContextCategoryKey,
  ContextUsage,
  ThreadStats,
  CreditAmount,
} from "@zulv/contracts";

/**
 * 对话详情"上下文与用量"(`ThreadUsage.tsx`)和输入框圆环摘要的纯逻辑。别叫 `threadUsage.ts`:
 * 和组件只差大小写,macOS 上会让 `.module.css` 的类型找不到。
 */

/** 横条上的一段:`share` 是占整根条的比例(0–1)。 */
export interface BarSegment<K extends string = string> {
  readonly key: K;
  readonly tokens: number;
  readonly share: number;
}

/** 分类的配色:按固定顺序取主题分类色板(`--chart-1…`),认不出的分类用后面的颜色。 */
const CATEGORY_ORDER: ReadonlyArray<ContextCategoryKey> = [
  "systemPrompt",
  "systemTools",
  "mcpTools",
  "customAgents",
  "memoryFiles",
  "skills",
  "messages",
];

export const categoryColor = (key: ContextCategoryKey | null, index: number): string => {
  const known = key === null ? -1 : CATEGORY_ORDER.indexOf(key);
  return `var(--chart-${known >= 0 ? known + 1 : 8 + (index % 3)})`;
};

export interface ContextView {
  readonly used: number;
  readonly size: number | null;
  /** 0–100,取整;窗口大小不知道是 null。 */
  readonly percent: number | null;
  readonly estimated: boolean;
  /** agent 给了构成(只有 Claude):分类各占多少;否则是 null,界面只画一根占比条。 */
  readonly categories: ReadonlyArray<{
    readonly key: ContextCategoryKey | null;
    readonly label: string;
    readonly tokens: number;
    readonly share: number;
    readonly color: string;
  }> | null;
  /** 延迟加载、不占上下文的工具(单独写一行)。 */
  readonly deferred: number | null;
  /** 为自动压缩预留的部分。 */
  readonly reserved: number | null;
  readonly measuredAt: number | null;
}

/**
 * 当前会话的上下文:已用和窗口用线程上的实时数(`thread.context`);构成用最近一次探测的结果,
 * 只认同一个 agent 的。构成按窗口大小算比例(不知道窗口就按探测时的已用)。
 */
export function contextView(
  context: ContextUsage | undefined,
  breakdown: ContextBreakdown | null,
  windowSize: number | null,
): ContextView | null {
  const exact =
    breakdown !== null && (context === undefined || breakdown.agentId === context.agentId)
      ? breakdown
      : null;
  if (context === undefined && exact === null) return null;
  const used = context?.used ?? exact!.used;
  const size = context?.size ?? exact?.size ?? windowSize;
  const percent =
    size === null || size <= 0 ? null : Math.min(100, Math.max(0, Math.round((used / size) * 100)));
  const scale = exact?.size ?? size ?? exact?.used ?? 0;
  const inContext = exact?.categories.filter((category) => category.key !== "deferredTools") ?? [];
  const deferred = exact?.categories
    .filter((category) => category.key === "deferredTools")
    .reduce((sum, category) => sum + category.tokens, 0);
  return {
    used,
    size,
    percent,
    estimated: context?.estimated === true && exact === null,
    categories:
      exact === null || inContext.length === 0
        ? null
        : inContext.map((category, index) => ({
            ...category,
            share: scale > 0 ? category.tokens / scale : 0,
            color: categoryColor(category.key, index),
          })),
    deferred: deferred === undefined || deferred === 0 ? null : deferred,
    reserved: exact?.reserved ?? null,
    measuredAt: exact?.measuredAt ?? null,
  };
}

export type TokenPart = "cacheRead" | "cacheWrite" | "input" | "output";

/** token 构成条:缓存读 / 缓存写 / 未缓存输入 / 输出,0 的不出。 */
export function tokenSegments(tokens: ThreadStats["tokens"]): BarSegment<TokenPart>[] {
  if (tokens.total <= 0) return [];
  return (["cacheRead", "cacheWrite", "input", "output"] as const)
    .map((key) => ({ key, tokens: tokens[key], share: tokens[key] / tokens.total }))
    .filter((segment) => segment.tokens > 0);
}

export type TimePart = "model" | "tool" | "wait";

/** 用时条:模型 / 工具 / 等审批,0 的不出。 */
export function timeSegments(activity: ThreadStats["activity"]): BarSegment<TimePart>[] {
  const total = activity.modelMs + activity.toolMs + activity.waitMs;
  if (total <= 0) return [];
  return [
    { key: "model" as const, tokens: activity.modelMs, share: activity.modelMs / total },
    { key: "tool" as const, tokens: activity.toolMs, share: activity.toolMs / total },
    { key: "wait" as const, tokens: activity.waitMs, share: activity.waitMs / total },
  ].filter((segment) => segment.tokens > 0);
}

/** 时长:`850ms`、`2.4s`、`42s`、`3m 05s`、`1h 05m`。 */
export function formatDuration(ms: number): string {
  const value = Math.max(0, ms);
  if (value < 1000) return `${Math.round(value)}ms`;
  if (value < 10_000) return `${(Math.round(value / 100) / 10).toFixed(1)}s`;
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** 有费用可写:算出了金额,或者有没定价的 token(要说明)。 */
export const hasCost = (cost: ThreadStats["cost"]): boolean =>
  cost.source !== null || cost.unpricedTokens > 0;

/** 有用时可写:至少一个回合计过时。 */
export const hasTiming = (activity: ThreadStats["activity"]): boolean => activity.measuredTurns > 0;

/** 整组可写:有上下文用量,或者有过回合。 */
export const hasUsage = (stats: ThreadStats | null, context: ContextUsage | undefined): boolean =>
  context !== undefined ||
  (stats !== null &&
    (stats.activity.turns + stats.activity.agentTurns > 0 || stats.tokens.turnsCounted > 0));

/** 一笔点数(Kiro 的 credits):`0.16 credits`;不到 0.01 写 `<0.01`。几种单位用 ` · ` 连起来。 */
export function formatCredits(credits: ReadonlyArray<CreditAmount>, locale: string): string | null {
  const parts = credits
    .filter((credit) => credit.amount > 0)
    .map((credit) => {
      const number =
        credit.amount < 0.01
          ? `<${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(0.01)}`
          : new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(credit.amount);
      const unit = credit.amount === 1 ? credit.unit : (credit.unitPlural ?? credit.unit);
      return `${number} ${unit}`;
    });
  return parts.length === 0 ? null : parts.join(" · ");
}
