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
  const hint =
    totals &&
    (isCost
      ? totals.unpricedTokens > 0
        ? t("tokensPage.unpricedHint", { tokens: formatTokens(totals.unpricedTokens, locale) })
        : t("tokensPage.estimatedHint")
      : t("tokensPage.reasoningLine", { tokens: formatTokens(totals.reasoning, locale) }));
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
      <strong title={totals?.totalTokens.toLocaleString(locale)}>{value ?? "—"}</strong>
      {hint && <small>{hint}</small>}
    </section>
  );
}
