import type { UsageSeries } from "@zulv/contracts";
import { PivotTable, TYPES, type PivotTableConstructorOptions } from "@visactor/vtable";
import { ArrowLeftRight } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "../i18n/index.ts";
import { useTheme } from "../theme/index.ts";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
import { mixColors } from "./canvasColor.ts";
import { useMarkImages } from "./markImages.ts";
import {
  PIVOT_AXES,
  aggregatePivot,
  buildPivotData,
  setPivotSlot,
  swapPivotAxes,
  type PivotConfig,
  type PivotSlot,
} from "./pivotModel.ts";
import { formatPercent, formatUsd, type Metric } from "./usageFormat.ts";
import { useAmountFormat, useMetricLabel, useUsageSource } from "./usageUnit.tsx";
import type { UsageMark } from "./usageMark.tsx";
import { PIVOT_MEASURES, type Axis, type Dimension, type PivotMeasure } from "./usageSeries.ts";
import styles from "./UsagePivot.module.css";

const NONE = "none";
const INDICATOR = "value";

interface Props {
  readonly series: UsageSeries;
  readonly metric: Metric;
  readonly config: PivotConfig;
  readonly onConfig: (config: PivotConfig) => void;
  readonly labelOf: (dimension: Dimension, key: string) => string;
  readonly markOf: (dimension: Dimension, key: string) => UsageMark | undefined;
}

/**
 * 透视表:用 VTable 的 PivotTable(画布渲染,表头冻结、合计、小计、拖动列宽、复制都是它自带的)。
 * 行、列各最多两层维度和度量由上面的下拉选;格子底色随数值深浅。
 */
export default function UsagePivot({ series, metric, config, onConfig, labelOf, markOf }: Props) {
  const { t, i18n } = useTranslation();
  const formatAmount = useAmountFormat();
  const metricLabel = useMetricLabel();
  // 点数页只有一个数(点数放在 input 里),输入 / 缓存 / 输出这些拆分没有意义
  const credits = useUsageSource() === "credits";
  const locale = i18n.language;
  const { tokens } = useTheme().resolved;
  const imageOf = useMarkImages();
  const host = useRef<HTMLDivElement>(null);
  const data = useMemo(() => buildPivotData(series, labelOf), [series, labelOf]);
  const { rows, columns, measure } = config;
  const money = measure === "total" && metric === "cost";

  useEffect(() => {
    const element = host.current!;
    const title = (axis: Axis) => t(`tokensPage.axis.${axis}`);
    const show = (value: unknown) => {
      if (typeof value !== "number") return "—";
      if (measure === "cacheHit") return formatPercent(value, locale);
      return money ? formatUsd(value, locale) : formatAmount(value, locale);
    };
    const { aggregationRules, calculatedFieldRules } = aggregationOf(measure, metric);
    const cellMax = maxCell(data.records, rows, columns, measure, metric);
    const sortBy = (axis: Axis) => ({
      sortField: axis,
      sortBy: data.order[axis],
    });
    // 表头上 Provider 和项目的名字前画图标;合计、小计查不到键,不画
    const headerIcon =
      (axis: "agent" | "project") =>
      ({ value }: { value?: unknown }) => {
        const key = data.keys[axis].get(String(value));
        if (key === undefined) return undefined;
        const src = imageOf(markOf(axis, key));
        return src === undefined
          ? undefined
          : {
              type: "image" as const,
              src,
              name: `usage-${axis}-${key}`,
              width: 14,
              height: 14,
              marginRight: 6,
              positionType: TYPES.IconPosition.contentLeft,
            };
      };
    const dimension = (axis: Axis) => ({
      dimensionKey: axis,
      title: title(axis),
      ...(axis === "agent" || axis === "project" ? { headerIcon: headerIcon(axis) } : {}),
    });
    const totalLabels = [t("tokensPage.pivot.total"), t("tokensPage.pivot.subtotal")];
    const font = getComputedStyle(document.body).fontFamily;
    const fontSize = parseFloat(getComputedStyle(document.body).getPropertyValue("--font-size-sm"));
    const head = {
      fontFamily: font,
      fontSize,
      fontWeight: 500,
      color: tokens["text-2"],
      bgColor: tokens["bg-inset"],
      borderColor: tokens["border-subtle"],
      hover: {
        cellBgColor: tokens["bg-hover"],
        inlineRowBgColor: tokens["bg-hover"],
        inlineColumnBgColor: tokens["bg-hover"],
      },
    };
    const options: PivotTableConstructorOptions = {
      records: data.records,
      rows: rows.map(dimension),
      columns: columns.map(dimension),
      indicators: [
        {
          indicatorKey: INDICATOR,
          title:
            measure === "total" ? metricLabel(metric) : t(`tokensPage.pivot.measure.${measure}`),
          width: "auto",
          minWidth: 90,
          format: show,
          style: {
            textAlign: "right",
            bgColor: ({ dataValue, col, row, table }) => {
              const value =
                typeof dataValue === "string" ? Number.parseFloat(dataValue) : dataValue;
              if (!Number.isFinite(value) || cellMax === 0) return tokens["bg-raised"];
              const { colHeaderPaths = [], rowHeaderPaths = [] } = table.getCellHeaderPaths(
                col,
                row,
              ) as {
                colHeaderPaths?: TYPES.IDimensionInfo[];
                rowHeaderPaths?: TYPES.IDimensionInfo[];
              };
              const total = [...colHeaderPaths, ...rowHeaderPaths].some(
                (path) => path.value !== undefined && totalLabels.includes(path.value),
              );
              return total
                ? tokens["bg-inset"]
                : mixColors(
                    tokens["bg-raised"],
                    tokens.link,
                    0.04 + 0.26 * Math.min(1, value / cellMax),
                  );
            },
          },
        },
      ],
      indicatorsAsCol: true,
      hideIndicatorName: true,
      corner: { titleOnDimension: "all" },
      dataConfig: {
        sortRules: [...rows, ...columns].map(sortBy),
        aggregationRules,
        calculatedFieldRules,
        totals: {
          row: {
            showGrandTotals: true,
            showSubTotals: rows.length > 1,
            subTotalsDimensions: rows.slice(0, -1),
            grandTotalLabel: totalLabels[0]!,
            subTotalLabel: totalLabels[1]!,
          },
          column: {
            showGrandTotals: columns.length > 0,
            showSubTotals: columns.length > 1,
            subTotalsDimensions: columns.slice(0, -1),
            grandTotalLabel: totalLabels[0]!,
            subTotalLabel: totalLabels[1]!,
          },
        },
      },
      widthMode: "standard",
      defaultHeaderColWidth: "auto",
      defaultRowHeight: 24 + fontSize,
      theme: {
        underlayBackgroundColor: tokens["bg-raised"],
        defaultStyle: {
          fontFamily: font,
          fontSize,
          color: tokens["text-1"],
          borderColor: tokens["border-subtle"],
        },
        headerStyle: head,
        rowHeaderStyle: {
          ...head,
          bgColor: tokens["bg-raised"],
          fontWeight: 400,
          color: tokens["text-1"],
        },
        cornerHeaderStyle: { ...head, color: tokens["text-3"] },
        bodyStyle: {
          fontFamily: font,
          fontSize,
          color: tokens["text-1"],
          bgColor: tokens["bg-raised"],
          borderColor: tokens["border-subtle"],
          hover: {
            cellBgColor: tokens["bg-hover"],
            inlineRowBgColor: "transparent",
            inlineColumnBgColor: "transparent",
          },
        },
        frameStyle: { borderColor: tokens["border-subtle"], borderLineWidth: 0 },
        selectionStyle: {
          cellBorderColor: tokens.accent,
          cellBorderLineWidth: 1,
          cellBgColor: "transparent",
        },
        scrollStyle: {
          scrollRailColor: "transparent",
          scrollSliderColor: tokens.border,
          hoverOn: true,
        },
      },
    };
    const table = new PivotTable(element, options);
    const observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight) table.resize();
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      table.release();
    };
  }, [data, rows, columns, measure, metric, money, locale, t, tokens, imageOf, markOf]);

  const slotValue = (slot: PivotSlot): string =>
    ({ row: rows[0], rowSub: rows[1], column: columns[0], columnSub: columns[1] })[slot] ?? NONE;
  const axisOptions = PIVOT_AXES.map((axis) => ({
    value: axis,
    label: t(`tokensPage.axis.${axis}`),
  }));
  const none = { value: NONE, label: t("tokensPage.pivot.none") };
  const slot = (id: PivotSlot, label: string, optional: boolean) => (
    <label key={id}>
      <span>{label}</span>
      <Select
        value={slotValue(id)}
        label={label}
        options={optional ? [none, ...axisOptions] : axisOptions}
        onChange={(next) =>
          onConfig(setPivotSlot(config, id, next === NONE ? null : (next as Axis)))
        }
      />
    </label>
  );
  const measureLabel = (id: PivotMeasure) =>
    id === "total" ? metricLabel(metric) : t(`tokensPage.pivot.measure.${id}`);

  return (
    <section className={styles.root}>
      <div className={styles.controls}>
        <div className={styles.group}>
          {slot("row", t("tokensPage.pivot.rows"), false)}
          {slot("rowSub", t("tokensPage.pivot.rowsSub"), true)}
        </div>
        <Button
          icon
          variant="ghost"
          aria-label={t("tokensPage.pivot.swap")}
          title={t("tokensPage.pivot.swap")}
          disabled={columns.length === 0}
          onClick={() => onConfig(swapPivotAxes(config))}
        >
          <ArrowLeftRight size={14} />
        </Button>
        <div className={styles.group}>
          {slot("column", t("tokensPage.pivot.columns"), true)}
          {slot("columnSub", t("tokensPage.pivot.columnsSub"), true)}
        </div>
        <label>
          <span>{t("tokensPage.pivot.values")}</span>
          <Select
            value={measure}
            label={t("tokensPage.pivot.values")}
            options={(credits ? (["total"] as const) : PIVOT_MEASURES).map((id) => ({
              value: id,
              label: measureLabel(id),
            }))}
            onChange={(next) => onConfig({ ...config, measure: next as PivotMeasure })}
          />
        </label>
      </div>
      <div ref={host} className={styles.table} role="img" aria-label={t("tokensPage.tabs.pivot")} />
    </section>
  );
}

/** 所有叶子格子里的最大值(底色的深浅按它算)。 */
function maxCell(
  records: ReadonlyArray<Record<string, string | number>>,
  rows: ReadonlyArray<Axis>,
  columns: ReadonlyArray<Axis>,
  measure: PivotMeasure,
  metric: Metric,
): number {
  const groups = new Map<string, Array<Record<string, string | number>>>();
  for (const record of records) {
    const key = JSON.stringify([...rows, ...columns].map((axis) => record[axis]));
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [record]);
    else group.push(record);
  }
  let max = 0;
  for (const group of groups.values())
    max = Math.max(max, aggregatePivot(group, measure, metric) ?? 0);
  return max;
}

/**
 * 格子的聚合:能直接相加的度量用 SUM(合计、小计由 VTable 照常算);金额要判断是不是全未定价、
 * 缓存命中率是比值,这两个用"计算字段"从同一格里相加后的几个字段算出来。
 */
function aggregationOf(measure: PivotMeasure, metric: Metric) {
  const calculated = (
    dependIndicatorKeys: string[],
    calculateFun: (values: Record<string, number>) => unknown,
  ) => ({
    aggregationRules: [],
    calculatedFieldRules: [{ key: INDICATOR, dependIndicatorKeys, calculateFun }],
  });
  if (measure === "cacheHit") {
    return calculated(["cacheRead", "input", "cacheWrite"], (v) => {
      const all = v["input"]! + v["cacheRead"]! + v["cacheWrite"]!;
      return all === 0 ? null : v["cacheRead"]! / all;
    });
  }
  if (measure === "total" && metric === "cost") {
    return calculated(["costUsd", "totalTokens", "unpricedTokens"], (v) =>
      v["totalTokens"]! > 0 && v["unpricedTokens"] === v["totalTokens"] ? null : v["costUsd"],
    );
  }
  return {
    aggregationRules: [
      {
        indicatorKey: INDICATOR,
        field: measure === "total" ? "totalTokens" : measure,
        aggregationType: TYPES.AggregationType.SUM,
      },
    ],
    calculatedFieldRules: [],
  };
}
