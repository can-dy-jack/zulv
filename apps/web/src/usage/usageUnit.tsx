import { createContext, useContext, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { formatTokens } from "./usageFormat.ts";

/**
 * 用量页统计哪一类:`tokens` 是报 token 的 agent(主页面);`credits` 是只报点数的(Kiro,二级页面)。
 * 点数那一类的结果和 token 的同一个形状(点数装在 token 字段里),组件只在显示数量和文案时看这里。
 */
export type UsageSource = "tokens" | "credits";

const SourceContext = createContext<UsageSource>("tokens");

export function UsageSourceProvider({
  source,
  children,
}: {
  readonly source: UsageSource;
  readonly children: ReactNode;
}) {
  return <SourceContext.Provider value={source}>{children}</SourceContext.Provider>;
}

export const useUsageSource = (): UsageSource => useContext(SourceContext);

/** 点数:最多两位小数,大了用紧凑写法(1.2K),不到 0.01 写 `<0.01`。 */
export function formatCreditAmount(value: number, locale?: string): string {
  if (value === 0) return "0";
  if (Math.abs(value) < 0.01) return `<${new Intl.NumberFormat(locale).format(0.01)}`;
  if (Math.abs(value) < 1000)
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 2 }).format(
    value,
  );
}

/** 这一类的数量怎么写(token 紧凑整数,点数两位小数)。 */
export function useAmountFormat(): (value: number, locale?: string) => string {
  return useSource() === "credits" ? formatCreditAmount : formatTokens;
}

const useSource = useUsageSource;

/** 点数那一类有自己说法的文案(`creditsPage.<key>`);token 那一类是同名的 `tokensPage.<key>`。 */
export type UnitTextKey =
  | "total"
  | "estimatedHint"
  | "unpricedHint"
  | "unpricedNote"
  | "unpricedCount"
  | "empty"
  | "noData"
  | "metric.tokens";

/** 按这一类挑文案:`ut("total")` 在点数页是"总点数",主页面是"总 Token"。 */
export function useUnitText(): (key: UnitTextKey, options?: Record<string, unknown>) => string {
  const { t } = useTranslation();
  const source = useSource();
  return (key, options) =>
    String(
      (t as unknown as (key: string, options?: Record<string, unknown>) => string)(
        `${source === "credits" ? "creditsPage" : "tokensPage"}.${key}`,
        options,
      ),
    );
}

/** 统计口径的名字:数量那一档在点数页叫 Credits,主页面叫 Token;金额两边一样。 */
export function useMetricLabel(): (metric: "tokens" | "cost") => string {
  const { t } = useTranslation();
  const ut = useUnitText();
  return (metric) => (metric === "tokens" ? ut("metric.tokens") : t("tokensPage.metric.cost"));
}
