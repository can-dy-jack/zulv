import type { UsageCreditTotals, UsageTotals } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import { setIncludeCredits, useIncludeCredits } from "./creditPrefs.ts";
import { costText, formatUsd, metricValue, type Metric } from "./usageFormat.ts";
import { useAmountFormat, useMetricLabel, useUnitText } from "./usageUnit.tsx";
import styles from "./UsageSummary.module.css";

interface Props {
  readonly totals: UsageTotals | null;
  readonly metric: Metric;
  readonly onMetric: (metric: Metric) => void;
  /** 主页面才有:同样筛选下点数那部分折算的金额(没有点数记录就不给)。 */
  readonly credits?: UsageCreditTotals | undefined;
}

/**
 * 侧栏底部的总量:数量(Token,点数页是 Credits)或金额二选一,这里的切换管整个页面。
 * 主页面的金额可以加上点数折算的那部分(开关按设备记,默认加),加没加写在下面。
 */
export function UsageSummary({ totals, metric, onMetric, credits }: Props) {
  const { t, i18n } = useTranslation();
  const ut = useUnitText();
  const formatAmount = useAmountFormat();
  const metricLabel = useMetricLabel();
  const include = useIncludeCredits();
  const locale = i18n.language;
  const isCost = metric === "cost";
  const extra = credits !== undefined && credits.turns > 0 ? credits : null;
  const added = extra !== null && include ? extra.costUsd : 0;
  const tokenCost = totals === null ? null : metricValue(totals, "cost");
  const costValue =
    totals &&
    (added > 0 ? `≈ ${formatUsd((tokenCost ?? 0) + added, locale)}` : costText(totals, locale));
  const amountValue = totals && formatAmount(totals.totalTokens, locale);
  const currency = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  const costExact =
    totals && (tokenCost !== null || added > 0)
      ? currency.format((tokenCost ?? 0) + added)
      : undefined;
  const amountExact = totals?.totalTokens.toLocaleString(locale);
  const unpriced = totals !== null && totals.unpricedTokens > 0;
  const turns =
    totals &&
    t("tokensPage.turnsCount", {
      count: totals.turns,
      turns: totals.turns.toLocaleString(locale),
    });
  const costDetail = totals
    ? unpriced
      ? ut("unpricedHint", { tokens: formatAmount(totals.unpricedTokens, locale) })
      : ut("estimatedHint")
    : null;
  const amountDetail =
    totals && totals.reasoning > 0
      ? t("tokensPage.reasoningLine", { tokens: formatAmount(totals.reasoning, locale) })
      : null;
  return (
    <section
      className={styles.root}
      data-metric={metric}
      aria-label={isCost ? t("tokensPage.cost") : ut("total")}
    >
      <svg className={styles.contours} viewBox="0 0 200 104" fill="none" aria-hidden>
        {Array.from({ length: 16 }, (_, i) => (
          <path
            key={i}
            d={`M0 ${60 + i * 3} C70 ${-20 + i * 5}, 105 ${138 - i * 2}, 210 ${i * 5}`}
            stroke="currentColor"
            strokeWidth="0.8"
          />
        ))}
      </svg>
      <div className={styles.head}>
        <span>{isCost ? t("tokensPage.cost") : ut("total")}</span>
        <SegmentedControl
          value={metric}
          onChange={onMetric}
          label={t("tokensPage.metric.label")}
          options={[
            { value: "tokens", label: metricLabel("tokens") },
            { value: "cost", label: metricLabel("cost") },
          ]}
        />
      </div>
      {/* 两种口径的内容叠在同一格里,只显示当前那份:卡片一直是两者里高的那个高度,切换时不跳 */}
      <div className={styles.views}>
        <div className={styles.view} data-active={!isCost || undefined} aria-hidden={isCost}>
          <strong title={amountExact}>{amountValue ?? "—"}</strong>
          {(turns || amountDetail) && (
            <div className={styles.meta}>
              {turns && <span>{turns}</span>}
              {amountDetail && <span>{amountDetail}</span>}
            </div>
          )}
        </div>
        <div className={styles.view} data-active={isCost || undefined} aria-hidden={!isCost}>
          <strong title={costExact}>{costValue ?? "—"}</strong>
          {(turns || costDetail) && (
            <div className={styles.meta}>
              {turns && <span>{turns}</span>}
              {costDetail && <span data-tone={unpriced ? "warning" : undefined}>{costDetail}</span>}
            </div>
          )}
          {extra !== null && (
            <div
              className={styles.credits}
              title={t("creditsPage.include.hint")}
              data-usage-credits
            >
              <span data-included={include || undefined}>
                {include
                  ? t("creditsPage.include.line", {
                      amount: formatUsd(extra.costUsd, locale),
                      turns: extra.turns.toLocaleString(locale),
                    })
                  : t("creditsPage.include.excluded", { amount: formatUsd(extra.costUsd, locale) })}
              </span>
              <Switch
                size="sm"
                checked={include}
                onCheckedChange={setIncludeCredits}
                aria-label={t("creditsPage.include.label")}
                title={t("creditsPage.include.hint")}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
