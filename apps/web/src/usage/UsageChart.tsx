import type { UsageSeries } from "@zulv/contracts";
import { memo, useMemo } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Chart } from "../ui/charts/Chart.tsx";
import type { ChartOption } from "../ui/charts/chartCore.ts";
import { useChartTheme } from "../ui/charts/chartTheme.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { formatPercent, formatTokens, formatUsd, type Metric } from "./usageFormat.ts";
import { bucketLabel, cellMetric, stackSeries, type Dimension } from "./usageSeries.ts";
import { useSeriesColors } from "./useSeriesColors.ts";
import styles from "./UsageChart.module.css";

/** tooltip 里最多逐项列出的系列数,其余合并成一行。 */
const TOOLTIP_ROWS = 10;
const ZOOM_FROM_BUCKETS = 60;
const DIMENSIONS: ReadonlyArray<Dimension> = ["agent", "model", "project"];

interface Props {
  readonly series: UsageSeries;
  readonly metric: Metric;
  readonly dimension: Dimension;
  readonly onDimension: (dimension: Dimension) => void;
  readonly labelOf: (dimension: Dimension, key: string) => string;
}

function element(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 用量堆叠柱状图:横轴是时间(粒度随范围),纵轴是 Token 或金额,按 Agent / 模型 / 项目叠加。 */
export default memo(function UsageChart({
  series,
  metric,
  dimension,
  onDimension,
  labelOf,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { tokens, axisLabel, tooltip, base } = useChartTheme();
  const colors = useSeriesColors();
  const { granularity, buckets } = series;
  const isCost = metric === "cost";
  const stacks = useMemo(() => stackSeries(series, dimension, metric), [series, dimension, metric]);
  const format = (value: number) =>
    isCost ? formatUsd(value, locale) : formatTokens(value, locale);
  const exact = new Intl.NumberFormat(locale);
  const value = (amount: number) => (isCost ? formatUsd(amount, locale) : exact.format(amount));

  const option: ChartOption = (() => {
    const names = stacks.map((item) => labelOf(dimension, item.key));
    const zoom = buckets.length > ZOOM_FROM_BUCKETS;
    const details = (at: number) => {
      const rows = stacks
        .map((item, index) => ({ index, amount: cellMetric(item.totals[at]!, metric) }))
        .filter((row) => row.amount > 0)
        .sort((a, b) => b.amount - a.amount);
      const total = rows.reduce((sum, row) => sum + row.amount, 0);
      const unpriced = stacks.reduce((sum, item) => sum + item.totals[at]!.unpricedTokens, 0);
      const root = element("div", styles.tip);
      const head = element("div", styles.tipHead);
      head.append(
        element("strong", undefined, bucketLabel(buckets[at]!, granularity, true)),
        element("span", undefined, value(total)),
      );
      root.append(head);
      for (const { index, amount } of rows.slice(0, TOOLTIP_ROWS)) {
        const row = element("div", styles.tipRow);
        const dot = element("i");
        dot.style.background = colors[index % colors.length]!;
        row.append(
          dot,
          element("span", styles.tipName, names[index]),
          element("span", undefined, value(amount)),
          element("span", styles.tipShare, formatPercent(amount / total, locale)),
        );
        root.append(row);
      }
      if (rows.length > TOOLTIP_ROWS) {
        const rest = rows.slice(TOOLTIP_ROWS).reduce((sum, row) => sum + row.amount, 0);
        const row = element("div", styles.tipRow);
        row.append(
          element("i"),
          element(
            "span",
            styles.tipName,
            t("tokensPage.others", { count: rows.length - TOOLTIP_ROWS }),
          ),
          element("span", undefined, value(rest)),
          element("span", styles.tipShare, formatPercent(rest / total, locale)),
        );
        root.append(row);
      }
      if (isCost && unpriced > 0) {
        root.append(
          element(
            "div",
            styles.tipNote,
            t("tokensPage.unpricedCount", { tokens: formatTokens(unpriced, locale) }),
          ),
        );
      }
      return root;
    };
    return {
      ...base,
      color: [...colors],
      legend: {
        type: "scroll",
        top: 0,
        left: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 14,
        icon: "roundRect",
        textStyle: {
          fontFamily: axisLabel.fontFamily,
          fontSize: axisLabel.fontSize,
          color: tokens["text-2"],
        },
        pageIconColor: tokens["text-2"],
        pageIconInactiveColor: tokens["text-disabled"],
        pageTextStyle: {
          fontFamily: axisLabel.fontFamily,
          fontSize: axisLabel.fontSize,
          color: tokens["text-3"],
        },
        data: names,
      },
      grid: { top: 40, left: 0, right: 0, bottom: zoom ? 34 : 2, outerBoundsMode: "same" },
      tooltip: {
        ...tooltip,
        // 富文本模式没法给每一行配不同的颜色,这里用 DOM 元素(样式在 UsageChart.module.css)
        renderMode: "html",
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: tokens["bg-hover"] } },
        formatter: (params) => {
          const item = Array.isArray(params) ? params[0] : params;
          return item === undefined ? "" : details(item.dataIndex);
        },
      },
      xAxis: {
        type: "category",
        data: buckets.map((bucket) => bucketLabel(bucket, granularity)),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: tokens.border } },
        axisLabel: { ...axisLabel },
      },
      yAxis: {
        type: "value",
        splitNumber: 4,
        minInterval: isCost ? 0 : 1,
        splitLine: { lineStyle: { color: tokens["border-subtle"] } },
        axisLabel: { ...axisLabel, formatter: (amount: number) => format(amount) },
      },
      dataZoom: zoom
        ? [
            {
              type: "slider",
              xAxisIndex: 0,
              bottom: 2,
              height: 18,
              showDataShadow: false,
              showDetail: false,
              brushSelect: false,
              borderColor: tokens.border,
              fillerColor: tokens["bg-active"],
              handleStyle: { color: tokens["text-2"], borderColor: tokens.border },
            },
          ]
        : [],
      series: stacks.map((item, index) => ({
        type: "bar" as const,
        stack: "usage",
        name: names[index]!,
        barMaxWidth: 44,
        emphasis: { focus: "series" as const },
        itemStyle: {
          color: colors[index % colors.length]!,
          opacity: index < colors.length ? 1 : 0.65,
          borderColor: tokens["bg-raised"],
          borderWidth: 0.5,
        },
        data: [...item.values],
      })),
    };
  })();

  const label = `${t("tokensPage.usageChart")} · ${t(`tokensPage.metric.${metric}`)}`;
  return (
    <section className={styles.root}>
      <div className={styles.header}>
        <h2>
          {t("tokensPage.usageChart")}
          <span>{t(`tokensPage.granularity.${granularity}`)}</span>
        </h2>
        <SegmentedControl
          value={dimension}
          onChange={onDimension}
          label={t("tokensPage.dimension")}
          options={DIMENSIONS.map((id) => ({ value: id, label: t(`tokensPage.filter.${id}`) }))}
        />
      </div>
      <Chart className={styles.plot} option={option} label={label} />
      <ol className={styles.accessible}>
        {buckets.map((bucket, at) => (
          <li key={bucket}>
            {bucketLabel(bucket, granularity, true)}:{" "}
            {value(stacks.reduce((sum, item) => sum + item.values[at]!, 0))}
          </li>
        ))}
      </ol>
    </section>
  );
});
