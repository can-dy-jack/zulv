import type { UsageTotals } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { costText, formatTokens, type Metric } from "./usageFormat.ts";
import styles from "./UsageSummary.module.css";

interface Props {
  readonly totals: UsageTotals | null;
  readonly metric: Metric;
  readonly onMetric: (metric: Metric) => void;
}

/** 侧栏底部的总量:Token 或金额二选一,这里的切换管整个页面。 */
export function UsageSummary({ totals, metric, onMetric }: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const isCost = metric === "cost";
  const value =
    totals && (isCost ? costText(totals, locale) : formatTokens(totals.totalTokens, locale));
  const exact = totals
    ? isCost
      ? new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "USD",
          minimumFractionDigits: 2,
          maximumFractionDigits: 4,
        }).format(totals.costUsd)
      : totals.totalTokens.toLocaleString(locale)
    : undefined;
  const unpriced = totals !== null && totals.unpricedTokens > 0;
  const turns =
    totals &&
    t("tokensPage.turnsCount", {
      count: totals.turns,
      turns: totals.turns.toLocaleString(locale),
    });
  const detail = totals
    ? isCost
      ? unpriced
        ? t("tokensPage.unpricedHint", { tokens: formatTokens(totals.unpricedTokens, locale) })
        : t("tokensPage.estimatedHint")
      : totals.reasoning > 0
        ? t("tokensPage.reasoningLine", { tokens: formatTokens(totals.reasoning, locale) })
        : null
    : null;
  return (
    <section
      className={styles.root}
      aria-label={t(isCost ? "tokensPage.cost" : "tokensPage.total")}
    >
      <div className={styles.head}>
        <span>{t(isCost ? "tokensPage.cost" : "tokensPage.total")}</span>
        <SegmentedControl
          value={metric}
          onChange={onMetric}
          label={t("tokensPage.metric.label")}
          options={[
            { value: "tokens", label: t("tokensPage.metric.tokens") },
            { value: "cost", label: t("tokensPage.metric.cost") },
          ]}
        />
      </div>
      <strong title={exact}>{value ?? "—"}</strong>
      {(turns || detail) && (
        <div className={styles.meta}>
          {turns && <span>{turns}</span>}
          {detail && <span data-tone={isCost && unpriced ? "warning" : undefined}>{detail}</span>}
        </div>
      )}
    </section>
  );
}
