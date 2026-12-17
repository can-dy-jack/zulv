import type { UsageSummaryResult, UsageTotals } from "@zulv/contracts";
import { memo } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Chart } from "../ui/charts/Chart.tsx";
import type { ChartOption } from "../ui/charts/chartCore.ts";
import { useChartTheme } from "../ui/charts/chartTheme.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { UsageTrendChart } from "./UsageTrendChart.tsx";
import { formatPercent, formatTokens, metricValue, type Metric } from "./usageFormat.ts";
import { useTokenParts } from "./useTokenParts.ts";
import styles from "./UsageCharts.module.css";

interface Props {
  readonly data: UsageSummaryResult;
  readonly metric: Metric;
  readonly onChange: (metric: Metric) => void;
  readonly allTime: boolean;
}

export default memo(function UsageCharts({ data, metric, onChange, allTime }: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const unpriced = metricValue(data.totals, metric) === null;
  return (
    <div className={styles.charts}>
      <section className={styles.trend}>
        <div className={styles.header}>
          <h2>{t("tokensPage.trend")}</h2>
          <SegmentedControl
            value={metric}
            onChange={onChange}
            label={t("tokensPage.metric.label")}
            options={[
              { value: "tokens", label: t("tokensPage.metric.tokens") },
              { value: "cost", label: t("tokensPage.metric.cost") },
            ]}
          />
        </div>
        {unpriced ? (
          <div className={styles.noPrice}>
            {t("tokensPage.unpricedHint", {
              tokens: formatTokens(data.totals.totalTokens, locale),
            })}
          </div>
        ) : (
          <UsageTrendChart byDay={data.byDay} metric={metric} allTime={allTime} />
        )}
      </section>
      <Composition totals={data.totals} />
    </div>
  );
});

const Composition = memo(function Composition({ totals }: { readonly totals: UsageTotals }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const theme = useChartTheme();
  const slices = useTokenParts().map((part) => ({
    ...part,
    value: totals[part.key],
    ratio: totals.totalTokens ? totals[part.key] / totals.totalTokens : 0,
  }));
  const option: ChartOption = {
    ...theme.base,
    tooltip: {
      ...theme.tooltip,
      trigger: "item",
      formatter: (params) => {
        const item = Array.isArray(params) ? params[0] : params;
        const slice = item && slices[item.dataIndex];
        return slice
          ? `${slice.name}\n${slice.value.toLocaleString(locale)}\n${formatPercent(slice.ratio, locale)}`
          : "";
      },
    },
    series: [
      {
        type: "pie",
        radius: ["68%", "91%"],
        label: { show: false },
        stillShowZeroSum: false,
        emphasis: { scaleSize: 3 },
        itemStyle: { borderColor: theme.tokens["bg-raised"], borderWidth: 1 },
        data: slices.map(({ name, value, color }) => ({ name, value, itemStyle: { color } })),
      },
    ],
  };
  return (
    <section className={styles.composition}>
      <h2>{t("tokensPage.composition")}</h2>
      <div className={styles.body}>
        <div className={styles.donut}>
          <strong>{formatTokens(totals.totalTokens, locale)}</strong>
          <Chart className={styles.pie} option={option} label={t("tokensPage.composition")} />
        </div>
        <dl className={styles.legend}>
          {slices.map(({ key, name, value, color, ratio }) => (
            <div key={key} title={value.toLocaleString(locale)}>
              <dt>
                <i style={{ background: color }} />
                {name}
              </dt>
              <dd>{formatTokens(value, locale)}</dd>
              <dd>{formatPercent(ratio, locale)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
});
