import type { UsageSeries } from "@zulv/contracts";
import { ChartNoAxesCombined, DollarSign, TrendingUp } from "lucide-react";
import { memo, useMemo } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Chart } from "../ui/charts/Chart.tsx";
import type { ChartOption } from "../ui/charts/chartCore.ts";
import { useChartTheme } from "../ui/charts/chartTheme.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { mixColors } from "./canvasColor.ts";
import { formatPercent, formatTokens, formatUsd, type Metric } from "./usageFormat.ts";
import {
  bucketLabel,
  bucketStats,
  cellMetric,
  stackSeries,
  type Dimension,
} from "./usageSeries.ts";
import { seriesColorIndex, useSeriesColors } from "./useSeriesColors.ts";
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
  const { amounts, peak, peakIndex, average } = bucketStats(stacks, metric);
  const label = `${t("tokensPage.usageChart")} · ${t(`tokensPage.metric.${metric}`)} · ${t(`tokensPage.granularity.${granularity}`)}`;
  if (peak === null || average === null) {
    return (
      <section className={styles.noPrice} aria-label={label}>
        <DollarSign size={24} aria-hidden />
        {t("tokensPage.noPrice")}
      </section>
    );
  }
  // 系列色按总 Token 固定分配(不跟当前统计口径的排序变),切换 Token / 金额时同一个系列不会换颜色
  const colorIndex = seriesColorIndex(
    stacks.map(({ key, total }) => ({ key, totalTokens: total.totalTokens })),
  );
  const colorOf = (key: string) => colors[(colorIndex.get(key) ?? 0) % colors.length]!;
  const format = (value: number) =>
    isCost ? formatUsd(value, locale) : formatTokens(value, locale);
  // 金额很小时(不足 $0.01 的刻度)坐标轴要留着小数位,否则每个刻度都写成 <$0.01
  const preciseCost = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });
  const axisFormat = (amount: number) =>
    isCost && peak > 0 && peak < 0.1 ? preciseCost.format(amount) : format(amount);
  const exact = new Intl.NumberFormat(locale);
  const value = (amount: number | null) =>
    amount === null ? "—" : isCost ? formatUsd(amount, locale) : exact.format(amount);

  const option: ChartOption = (() => {
    // 同名系列(例如两个同名的 Provider 实例)在图例和 tooltip 里加键的前几位区分
    const rawNames = stacks.map((item) => ({ key: item.key, name: labelOf(dimension, item.key) }));
    const nameCounts = new Map<string, number>();
    for (const { name } of rawNames) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    const names = new Map(
      rawNames.map(({ key, name }) => [
        key,
        (nameCounts.get(name) ?? 0) > 1 ? `${name} (${key.slice(0, 8)})` : name,
      ]),
    );
    const zoom = buckets.length > ZOOM_FROM_BUCKETS;
    const tops = buckets.map((_, at) => stacks.findLastIndex((item) => item.values[at]! > 0));
    const radius = parseFloat(tokens["radius-sm"]);
    const details = (at: number) => {
      const rows = stacks
        .map((item) => ({
          key: item.key,
          name: names.get(item.key)!,
          amount: cellMetric(item.totals[at]!, metric),
        }))
        .filter((row) => row.amount > 0)
        .sort((a, b) => b.amount - a.amount);
      const total = rows.reduce((sum, row) => sum + row.amount, 0);
      const unpriced = stacks.reduce((sum, item) => sum + item.totals[at]!.unpricedTokens, 0);
      const root = element("div", styles.tip);
      const head = element("div", styles.tipHead);
      head.append(
        element("strong", undefined, bucketLabel(buckets[at]!, granularity, true)),
        element("span", undefined, value(amounts[at] ?? null)),
      );
      root.append(head);
      for (const { key, name, amount } of rows.slice(0, TOOLTIP_ROWS)) {
        const row = element("div", styles.tipRow);
        const dot = element("i");
        dot.style.background = colorOf(key);
        row.append(
          dot,
          element("span", styles.tipName, name),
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
        padding: 0,
        itemWidth: 9,
        itemHeight: 9,
        itemGap: 18,
        icon: "roundRect",
        textStyle: {
          fontFamily: axisLabel.fontFamily,
          fontSize: base.textStyle.fontSize,
          color: tokens["text-2"],
        },
        pageIconColor: tokens["text-2"],
        pageIconInactiveColor: tokens["text-disabled"],
        pageTextStyle: {
          fontFamily: axisLabel.fontFamily,
          fontSize: axisLabel.fontSize,
          color: tokens["text-3"],
        },
        data: stacks.map((item) => names.get(item.key)!),
      },
      grid: { top: 39, left: 0, right: 0, bottom: zoom ? 34 : 2, outerBoundsMode: "same" },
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
        axisLabel: { ...axisLabel, margin: 12 },
      },
      yAxis: {
        type: "value",
        splitNumber: 4,
        minInterval: isCost ? 0 : 1,
        splitLine: { lineStyle: { color: tokens.border, type: "dashed" } },
        axisLabel: { ...axisLabel, margin: 12, formatter: (amount: number) => axisFormat(amount) },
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
      series: stacks.map((item, index) => {
        const at = colorIndex.get(item.key) ?? 0;
        const color = colorOf(item.key);
        return {
          type: "bar" as const,
          stack: "usage",
          name: names.get(item.key)!,
          barMaxWidth: 44,
          barCategoryGap: "32%",
          emphasis: { focus: "series" as const },
          itemStyle: {
            color: {
              type: "linear" as const,
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color },
                { offset: 1, color: mixColors(color, tokens["bg-raised"], 0.24) },
              ],
            },
            opacity: at < colors.length ? 1 : 0.65,
            borderColor: tokens["bg-raised"],
            borderWidth: 0.5,
          },
          data: item.values.map((amount, i) =>
            tops[i] === index
              ? { value: amount, itemStyle: { borderRadius: [radius, radius, 0, 0] } }
              : amount,
          ),
        };
      }),
    };
  })();

  return (
    <section className={styles.root} aria-label={label}>
      <div className={styles.header}>
        <dl className={styles.stats}>
          <div title={t("tokensPage.averageHint", { count: buckets.length })}>
            <dt>
              <ChartNoAxesCombined size={15} aria-hidden />
              {t(`tokensPage.average.${granularity}`)} {t(`tokensPage.metric.${metric}`)}
            </dt>
            <dd>{format(average)}</dd>
          </div>
          <div>
            <dt>
              <TrendingUp size={15} aria-hidden />
              {t("tokensPage.peak")}
            </dt>
            <dd title={value(peak)}>
              {format(peak)}
              <span>{bucketLabel(buckets[peakIndex]!, granularity, true)}</span>
            </dd>
          </div>
        </dl>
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
            {bucketLabel(bucket, granularity, true)}: {value(amounts[at] ?? null)}
          </li>
        ))}
      </ol>
    </section>
  );
});
