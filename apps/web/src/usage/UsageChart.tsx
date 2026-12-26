import type { UsageSeries } from "@zulv/contracts";
import {
  ChartArea,
  ChartColumnStacked,
  ChartLine,
  ChartNoAxesCombined,
  DollarSign,
  TrendingUp,
} from "lucide-react";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Chart } from "../ui/charts/Chart.tsx";
import type { ChartOption } from "../ui/charts/chartCore.ts";
import { useChartTheme } from "../ui/charts/chartTheme.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { mixColors, parseColor } from "./canvasColor.ts";
import { iconElement, legendIcons, useMarkImages } from "./markImages.ts";
import { formatPercent, formatUsd, metricValue, type Metric } from "./usageFormat.ts";
import { useAmountFormat, useMetricLabel, useUnitText } from "./usageUnit.tsx";
import {
  bucketLabel,
  bucketStats,
  cellMetric,
  stackSeries,
  type Dimension,
} from "./usageSeries.ts";
import type { UsageMark } from "./usageMark.tsx";
import { seriesColorIndex, useSeriesColors } from "./useSeriesColors.ts";
import styles from "./UsageChart.module.css";

/** tooltip 里最多逐项列出的系列数,其余合并成一行。 */
const TOOLTIP_ROWS = 10;
const ZOOM_FROM_BUCKETS = 60;
const DIMENSIONS: ReadonlyArray<Dimension> = ["agent", "model", "project"];
const CHART_TYPES = ["bar", "line", "area"] as const;
type ChartType = (typeof CHART_TYPES)[number];
const CHART_ICONS = { bar: ChartColumnStacked, line: ChartLine, area: ChartArea };
const CHART_TYPE_KEY = "zulv.usage.chartType";

function loadChartType(): ChartType {
  try {
    const saved = localStorage.getItem(CHART_TYPE_KEY);
    return CHART_TYPES.find((id) => id === saved) ?? "bar";
  } catch {
    return "bar";
  }
}

function verticalGradient(top: string, bottom: string) {
  return {
    type: "linear" as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: top },
      { offset: 1, color: bottom },
    ],
  };
}

function areaGradient(color: string, stacked: boolean) {
  const rgb = parseColor(color).join(",");
  return verticalGradient(
    `rgba(${rgb},${stacked ? 0.68 : 0.24})`,
    `rgba(${rgb},${stacked ? 0.32 : 0.01})`,
  );
}

interface Props {
  readonly series: UsageSeries;
  readonly metric: Metric;
  readonly dimension: Dimension;
  readonly onDimension: (dimension: Dimension) => void;
  readonly labelOf: (dimension: Dimension, key: string) => string;
  readonly markOf: (dimension: Dimension, key: string) => UsageMark | undefined;
}

function element(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 折线图逐系列比较,柱状图和面积图按同一时间桶堆叠。 */
export default memo(function UsageChart({
  series,
  metric,
  dimension,
  onDimension,
  labelOf,
  markOf,
}: Props) {
  const { t, i18n } = useTranslation();
  const metricLabel = useMetricLabel();
  const formatAmount = useAmountFormat();
  const ut = useUnitText();
  const locale = i18n.language;
  const { tokens, axisLabel, tooltip, base } = useChartTheme();
  const colors = useSeriesColors();
  const imageOf = useMarkImages();
  const [chartType, setChartType] = useState(loadChartType);
  const changeChartType = (next: ChartType) => {
    setChartType(next);
    try {
      localStorage.setItem(CHART_TYPE_KEY, next);
    } catch {
      // 存储不可用时仍能切换视图。
    }
  };
  const isBar = chartType === "bar";
  const isArea = chartType === "area";
  const { granularity, buckets } = series;
  const isCost = metric === "cost";
  const stacks = useMemo(() => stackSeries(series, dimension, metric), [series, dimension, metric]);
  const { amounts, peak, peakIndex, average } = bucketStats(stacks, metric);
  const label = `${t("tokensPage.usageChart")} · ${t(`tokensPage.chartType.${chartType}`)} · ${metricLabel(metric)} · ${t(`tokensPage.granularity.${granularity}`)}`;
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
  // 整个系列都未定价时不画零线,但仍保留它的配色位置和 tooltip 未定价提示。
  const plotted =
    isCost && !isBar ? stacks.filter((item) => metricValue(item.total, metric) !== null) : stacks;
  const colorOf = (key: string) => colors[(colorIndex.get(key) ?? 0) % colors.length]!;
  const format = (value: number) =>
    isCost ? formatUsd(value, locale) : formatAmount(value, locale);
  // 金额很小时(不足 $0.01 的刻度)坐标轴要留着小数位,否则每个刻度都写成 <$0.01
  const preciseCost = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });
  const axisMax =
    isCost && chartType === "line"
      ? plotted.reduce((max, item) => Math.max(max, ...item.values), 0)
      : peak;
  const axisFormat = (amount: number) =>
    isCost && axisMax > 0 && axisMax < 0.1 ? preciseCost.format(amount) : format(amount);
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
    const images = new Map(stacks.map((item) => [item.key, imageOf(markOf(dimension, item.key))]));
    const legend = legendIcons(
      new Map(plotted.map((item) => [names.get(item.key)!, images.get(item.key)])),
    );
    const zoom = buckets.length > ZOOM_FROM_BUCKETS;
    const tops = isBar
      ? buckets.map((_, at) => stacks.findLastIndex((item) => item.values[at]! > 0))
      : [];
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
        const label = element("span", styles.tipLabel);
        const image = images.get(key);
        if (image !== undefined) label.append(iconElement(image, styles.tipIcon));
        label.append(element("span", styles.tipName, name));
        row.append(
          dot,
          label,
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
            ut("unpricedCount", { tokens: formatAmount(unpriced, locale) }),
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
        formatter: legend.formatter,
        textStyle: {
          fontFamily: axisLabel.fontFamily,
          fontSize: base.textStyle.fontSize,
          color: tokens["text-2"],
          rich: legend.rich,
        },
        pageIconColor: tokens["text-2"],
        pageIconInactiveColor: tokens["text-disabled"],
        pageTextStyle: {
          fontFamily: axisLabel.fontFamily,
          fontSize: axisLabel.fontSize,
          color: tokens["text-3"],
        },
        data: plotted.map((item) => names.get(item.key)!),
      },
      grid: { top: 39, left: 0, right: 0, bottom: zoom ? 34 : 2, outerBoundsMode: "same" },
      tooltip: {
        ...tooltip,
        // 富文本模式没法给每一行配不同的颜色,这里用 DOM 元素(样式在 UsageChart.module.css)
        renderMode: "html",
        trigger: "axis",
        axisPointer: isBar
          ? { type: "shadow", shadowStyle: { color: tokens["bg-hover"] } }
          : { type: "line", lineStyle: { type: "dashed", color: tokens["text-3"] } },
        formatter: (params) => {
          const item = Array.isArray(params) ? params[0] : params;
          return item === undefined ? "" : details(item.dataIndex);
        },
      },
      xAxis: {
        type: "category",
        boundaryGap: isBar,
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
      series: plotted.map((item, index) => {
        const at = colorIndex.get(item.key) ?? 0;
        const color = colorOf(item.key);
        const name = names.get(item.key)!;
        const opacity = at < colors.length ? 1 : 0.65;
        if (!isBar) {
          const fill = isArea || plotted.length === 1;
          // 未定价不是零支出。折线在该系列断开,堆叠面积只在整桶都未定价时断开。
          const data = item.values.map((amount, i) =>
            isCost && (isArea ? amounts[i] : metricValue(item.totals[i]!, metric)) === null
              ? "-"
              : amount,
          );
          return {
            type: "line" as const,
            name,
            ...(isArea ? { stack: "usage" } : {}),
            smooth: 0.2,
            smoothMonotone: "x" as const,
            symbol: "circle",
            symbolSize: 6,
            showSymbol: buckets.length <= 12 || data.includes("-"),
            lineStyle: { color, width: isArea ? 1.5 : 2.25, opacity },
            itemStyle: { color, borderColor: tokens["bg-raised"], borderWidth: 1.5 },
            ...(fill ? { areaStyle: { opacity, color: areaGradient(color, isArea) } } : {}),
            emphasis: { focus: "series" as const },
            data,
          };
        }
        return {
          type: "bar" as const,
          stack: "usage",
          name,
          barMaxWidth: 44,
          barCategoryGap: "32%",
          emphasis: { focus: "series" as const },
          itemStyle: {
            color: verticalGradient(color, mixColors(color, tokens["bg-raised"], 0.24)),
            opacity,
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
              {t(`tokensPage.average.${granularity}`)} {metricLabel(metric)}
            </dt>
            <dd>{format(average)}</dd>
          </div>
          <div>
            <dt>
              <TrendingUp size={15} aria-hidden />
              {t(
                chartType === "line" && plotted.length > 1
                  ? "tokensPage.totalPeak"
                  : "tokensPage.peak",
              )}
            </dt>
            <dd title={value(peak)}>
              {format(peak)}
              <span>{bucketLabel(buckets[peakIndex]!, granularity, true)}</span>
            </dd>
          </div>
        </dl>
        <div className={styles.controls}>
          <SegmentedControl
            value={chartType}
            onChange={changeChartType}
            label={t("tokensPage.chartType.label")}
            options={CHART_TYPES.map((id) => {
              const Icon = CHART_ICONS[id];
              return {
                value: id,
                label: <Icon className={styles.typeIcon} size={15} aria-hidden />,
                tooltip: t(`tokensPage.chartType.${id}`),
              };
            })}
          />
          <SegmentedControl
            value={dimension}
            onChange={onDimension}
            label={t("tokensPage.dimension")}
            options={DIMENSIONS.map((id) => ({ value: id, label: t(`tokensPage.filter.${id}`) }))}
          />
        </div>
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
