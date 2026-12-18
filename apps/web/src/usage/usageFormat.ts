import type { UsageTotals } from "@zulv/contracts";

export type Metric = "tokens" | "cost";

type PricedTotals = Pick<
  UsageTotals,
  "totalTokens" | "unpricedTokens" | "costUsd" | "estimatedCostUsd"
>;

export function metricValue(row: PricedTotals, metric: Metric): number | null {
  if (metric === "tokens") return row.totalTokens;
  return row.unpricedTokens > 0 && row.totalTokens === row.unpricedTokens ? null : row.costUsd;
}

export function costText(row: PricedTotals, locale: string): string {
  const value = metricValue(row, "cost");
  if (value === null) return "—";
  return `${row.estimatedCostUsd > 0 ? "≈ " : ""}${formatUsd(value, locale)}`;
}

/** 紧凑的 token 数:1234 → 1.23K,5_600_000 → 5.6M;小于 1000 原样。 */
export function formatTokens(value: number, locale?: string): string {
  if (Math.abs(value) < 1000) return String(Math.round(value));
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 2 }).format(
    value,
  );
}

/** 美元:不到 1 分显示 `<$0.01`,小额多留两位。 */
export function formatUsd(value: number, locale?: string): string {
  if (value === 0) return "$0";
  if (value < 0.01) return "<$0.01";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value < 1 ? 3 : 2,
    minimumFractionDigits: 2,
  }).format(value);
}

/** 缓存命中率:缓存读 /(输入 + 缓存读 + 缓存写);没有输入是 null。 */
export function cacheHitRate(totals: {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}): number | null {
  const denominator = totals.input + totals.cacheRead + totals.cacheWrite;
  return denominator === 0 ? null : totals.cacheRead / denominator;
}

export function formatPercent(value: number, locale?: string): string {
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  if (value > 0 && value < 0.01) return `<${percent.format(0.01)}`;
  if (value < 1 && value > 0.99) return `>${percent.format(0.99)}`;
  return percent.format(value);
}
