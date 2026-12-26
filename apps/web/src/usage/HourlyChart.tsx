import type { UsagePatternsResult } from "@zulv/contracts";
import { Clock3 } from "lucide-react";
import { useCalendarFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { Chart } from "../ui/charts/Chart.tsx";
import type { ChartOption } from "../ui/charts/chartCore.ts";
import { useChartTheme } from "../ui/charts/chartTheme.ts";
import { mixColors } from "./canvasColor.ts";
import { iconElement, legendIcons, useMarkImages } from "./markImages.ts";
import { HOURS } from "./patterns.ts";
import { formatPercent, formatUsd, metricValue, type Metric } from "./usageFormat.ts";
import { useAmountFormat, useMetricLabel, useUnitText } from "./usageUnit.tsx";
import type { UsageMark } from "./usageMark.tsx";
import type { Dimension } from "./usageSeries.ts";
import { useSeriesColors } from "./useSeriesColors.ts";
import styles from "./UsagePatterns.module.css";

interface Props {
  readonly data: UsagePatternsResult;
  readonly metric: Metric;
  readonly dimension: Dimension;
  readonly labelOf: (dimension: Dimension, key: string) => string;
  readonly markOf: (dimension: Dimension, key: string) => UsageMark | undefined;
}

export default function HourlyChart({ data, metric, dimension, labelOf, markOf }: Props) {
  const { t, i18n } = useTranslation();
  const formatAmount = useAmountFormat();
  const ut = useUnitText();
  const metricLabel = useMetricLabel();
  const format = useCalendarFormat();
  const { tokens, base, axisLabel, tooltip } = useChartTheme();
  const colors = useSeriesColors();
  const imageOf = useMarkImages();
  const isCost = metric === "cost";
  const total = metricValue(data.totals, metric);
  if (!data.totals.turns || total === null) {
    return (
      <div role="status" className={styles.message}>
        {t(total === null ? "tokensPage.noPrice" : "tokensPage.patterns.noUsage")}
      </div>
    );
  }
  const values = data.hours.map((hour) => metricValue(hour, metric));
  const peak = Math.max(...values.map((value) => value ?? 0));
  const peakHour = values.indexOf(peak);
  const groups = new Map<string, { key: string; tokens: number; values: number[] }>();
  for (const [hour, slot] of data.hours.entries()) {
    for (const row of slot[dimension]) {
      const key = row.key ?? "";
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { key, tokens: 0, values: HOURS.map(() => 0) }));
      group.tokens += row.totalTokens;
      group.values[hour] = metricValue(row, metric) ?? 0;
    }
  }
  const sorted = [...groups.values()].sort(
    (a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key),
  );
  const names = sorted.map((item) => labelOf(dimension, item.key));
  const series = sorted
    .map(({ key, values }, index) => {
      const name = names[index]!;
      return {
        values,
        image: imageOf(markOf(dimension, key)),
        color: colors[index % colors.length]!,
        name:
          names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} (${key.slice(0, 8)})`,
      };
    })
    .filter((item) => item.values.some((amount) => amount > 0));
  const tops = HOURS.map((hour) => series.findLastIndex((item) => item.values[hour]! > 0));
  const radius = parseFloat(tokens["radius-sm"]);
  const display = (amount: number) =>
    isCost ? formatUsd(amount, i18n.language) : formatAmount(amount, i18n.language);
  const legend = legendIcons(new Map(series.map((item) => [item.name, item.image])));
  const describe = (hour: number) => {
    const amount = values[hour];
    const unpriced = data.hours[hour]!.unpricedTokens;
    const lines: Array<{ text: string; image?: string | undefined }> = [
      { text: `${format.slot(hour)}   ${amount == null ? "–" : display(amount)}` },
    ];
    if (amount) {
      for (const item of series) {
        const value = item.values[hour]!;
        if (value > 0)
          lines.push({
            text: `${item.name}   ${display(value)}   ${formatPercent(value / amount, i18n.language)}`,
            image: item.image,
          });
      }
    }
    if (isCost && unpriced)
      lines.push({ text: ut("unpricedCount", { tokens: formatAmount(unpriced, i18n.language) }) });
    return lines;
  };
  const option: ChartOption = {
    ...base,
    grid: { top: 38, left: 0, right: 0, bottom: 2, outerBoundsMode: "same" },
    legend: {
      type: "scroll",
      left: 0,
      right: 0,
      top: 0,
      padding: 0,
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 18,
      icon: "roundRect",
      formatter: legend.formatter,
      textStyle: { ...base.textStyle, color: tokens["text-2"], rich: legend.rich },
      pageIconColor: tokens["text-2"],
      pageIconInactiveColor: tokens["text-disabled"],
      pageTextStyle: axisLabel,
    },
    tooltip: {
      ...tooltip,
      trigger: "axis",
      axisPointer: { type: "shadow", shadowStyle: { color: tokens["bg-hover"] } },
      formatter(params) {
        const item = Array.isArray(params) ? params[0] : params;
        if (!item) return "";
        const node = document.createElement("div");
        for (const { text, image } of describe(item.dataIndex)) {
          const line = document.createElement("div");
          line.className = styles.tipLine!;
          if (image !== undefined) line.append(iconElement(image, styles.tipIcon));
          line.append(text);
          node.append(line);
        }
        return node;
      },
      renderMode: "html",
    },
    xAxis: {
      type: "category",
      data: HOURS.map(format.hour),
      axisLabel: { ...axisLabel, margin: 10 },
      axisTick: { show: false },
      axisLine: { lineStyle: { color: tokens.border } },
    },
    yAxis: {
      type: "value",
      splitNumber: 4,
      minInterval: isCost ? 0 : 1,
      splitLine: { lineStyle: { color: tokens.border, type: "dashed" } },
      axisLabel: {
        ...axisLabel,
        formatter: (value: number) =>
          isCost && peak < 0.1 ? `$${Number(value.toPrecision(3))}` : display(value),
      },
    },
    series: series.map(({ name, values, color }, index) => ({
      name,
      type: "bar" as const,
      stack: "usage",
      barMaxWidth: 44,
      barCategoryGap: "28%",
      itemStyle: {
        color: {
          type: "linear" as const,
          x: 0,
          x2: 0,
          y: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color },
            { offset: 1, color: mixColors(color, tokens["bg-raised"], 0.22) },
          ],
        },
      },
      emphasis: { focus: "series" as const },
      data: values.map((value, hour) => ({
        value,
        itemStyle: {
          opacity: hour === peakHour ? 1 : 0.76,
          borderRadius: tops[hour] === index ? [radius, radius, 0, 0] : 0,
        },
      })),
    })),
  };
  return (
    <>
      <div className={styles.readout}>
        <Clock3 size={15} aria-hidden />
        {t("tokensPage.patterns.peakHour")}
        {peak > 0 ? (
          <>
            <strong>{format.slot(peakHour)}</strong>
            <span>
              {display(peak)} · {formatPercent(peak / total, i18n.language)}
            </span>
          </>
        ) : (
          "–"
        )}
      </div>
      <Chart
        option={option}
        className={styles.plot}
        label={`${t("tokensPage.patterns.hourly")} · ${metricLabel(metric)}`}
      />
      <ol className={styles.accessible}>
        {HOURS.map((hour) => (
          <li key={hour}>
            {describe(hour)
              .map((line) => line.text)
              .join("\n")}
          </li>
        ))}
      </ol>
    </>
  );
}
