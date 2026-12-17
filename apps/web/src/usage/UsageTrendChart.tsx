import type { UsageDay } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { Chart } from "../ui/charts/Chart.tsx";
import type { ChartOption } from "../ui/charts/chartCore.ts";
import { useChartTheme } from "../ui/charts/chartTheme.ts";
import { costText, formatTokens, formatUsd, metricValue, type Metric } from "./usageFormat.ts";
import { useTokenParts } from "./useTokenParts.ts";
import styles from "./UsageCharts.module.css";

interface Props {
  readonly byDay: readonly UsageDay[];
  readonly metric: Metric;
  readonly allTime: boolean;
}

export function UsageTrendChart({ byDay, metric, allTime }: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { tokens, axisLabel, tooltip, base } = useChartTheme();
  const parts = useTokenParts();
  const active = byDay.filter((day) => day.turns > 0);
  const horizontal = active.length <= 3;
  // “全部”不显示首条记录以前的补零日，固定区间则保留完整日期轴。
  const days = horizontal
    ? active
    : allTime
      ? byDay.slice(byDay.findIndex((day) => day.turns > 0))
      : byDay;
  const zoom = days.length > 60;
  const isCost = metric === "cost";
  const number = new Intl.NumberFormat(locale);
  const value = (day: UsageDay) =>
    isCost ? costText(day, locale) : number.format(day.totalTokens);
  const details = (day: UsageDay) => {
    const lines = [`${day.date}    ${value(day)}`];
    if (isCost && day.unpricedTokens > 0) {
      lines.push(
        t("tokensPage.unpricedCount", { tokens: formatTokens(day.unpricedTokens, locale) }),
      );
    }
    if (!isCost) {
      for (const part of parts) lines.push(`${part.name}    ${number.format(day[part.key])}`);
    }
    return lines.join("\n");
  };
  const dates = {
    type: "category" as const,
    data: days.map((day) => day.date),
    axisTick: { show: false },
    axisLine: { show: !horizontal, lineStyle: { color: tokens.border } },
    axisLabel: {
      ...axisLabel,
      formatter: (date: string) => (horizontal ? date : date.slice(5)),
    },
  };
  const option: ChartOption = {
    ...base,
    grid: { top: 6, left: 0, right: 0, bottom: zoom ? 32 : 2, outerBoundsMode: "same" },
    tooltip: {
      ...tooltip,
      trigger: "axis",
      axisPointer: { type: "shadow", shadowStyle: { color: tokens["bg-hover"] } },
      formatter: (params) => {
        const item = Array.isArray(params) ? params[0] : params;
        const day = item && days[item.dataIndex];
        return day ? details(day) : "";
      },
    },
    xAxis: horizontal ? { type: "value", show: false } : dates,
    yAxis: horizontal
      ? [
          { ...dates, inverse: true },
          {
            ...dates,
            inverse: true,
            position: "right",
            data: days.map(value),
            axisLabel: { ...axisLabel, color: tokens["text-1"] },
            axisPointer: { show: false },
          },
        ]
      : {
          type: "value",
          splitNumber: 4,
          minInterval: isCost ? 0 : 1,
          splitLine: { lineStyle: { color: tokens["border-subtle"] } },
          axisLabel: {
            ...axisLabel,
            formatter: (amount: number) =>
              isCost ? formatUsd(amount, locale) : formatTokens(amount, locale),
          },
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
    series: isCost
      ? [
          {
            type: "bar",
            name: t("tokensPage.cost"),
            barMaxWidth: horizontal ? 18 : 44,
            itemStyle: { color: tokens.link },
            // ECharts 用 "-" 表示缺失的数据点，不把未定价的天画成免费。
            data: days.map((day) => metricValue(day, "cost") ?? "-"),
          },
        ]
      : parts.map(({ key, color, name }) => ({
          type: "bar" as const,
          stack: "tokens",
          name,
          barMaxWidth: horizontal ? 18 : 44,
          itemStyle: { color },
          data: days.map((day) => day[key]),
        })),
  };
  return (
    <>
      <Chart
        className={styles.plot}
        option={option}
        label={`${t("tokensPage.trend")} · ${t(`tokensPage.metric.${metric}`)}`}
      />
      <ol className={styles.accessible}>
        {days.map((day) => (
          <li key={day.date}>{details(day)}</li>
        ))}
      </ol>
    </>
  );
}
