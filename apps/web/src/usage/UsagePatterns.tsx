import type { UsagePatternsResult, UsageSummaryParams } from "@zulv/contracts";
import { Clock3, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useCalendarFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { FadeIn } from "../ui/Motion.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import ActivityCalendar, { HeatScale, moveCell } from "./ActivityCalendar.tsx";
import HourlyChart from "./HourlyChart.tsx";
import type { UsageMark } from "./usageMark.tsx";
import { heatLevel, HOURS, WEEK, weekdayMeans } from "./patterns.ts";
import { formatUsd, type Metric } from "./usageFormat.ts";
import { useAmountFormat, useMetricLabel, useUnitText } from "./usageUnit.tsx";
import { rangeBounds } from "./usageRange.ts";
import type { Dimension } from "./usageSeries.ts";
import { useUsageSummary } from "./useUsageSummary.ts";
import styles from "./UsagePatterns.module.css";

interface Props {
  readonly data: UsagePatternsResult;
  readonly params: UsageSummaryParams;
  readonly metric: Metric;
  readonly labelOf: (dimension: Dimension, key: string) => string;
  readonly markOf: (dimension: Dimension, key: string) => UsageMark | undefined;
}

function WeekGrid({ data, metric }: Pick<Props, "data" | "metric">) {
  const { t, i18n } = useTranslation();
  const formatAmount = useAmountFormat();
  const ut = useUnitText();
  const metricLabel = useMetricLabel();
  const format = useCalendarFormat();
  const cells = useMemo(() => weekdayMeans(data.week, metric), [data, metric]);
  const peak = cells.reduce((best, cell) => ((cell.value ?? 0) > (best.value ?? 0) ? cell : best));
  const [active, setActive] = useState<number | null>(null);
  const describe = ({ weekday, hour, value, count, totals }: typeof peak) => {
    const text = !count
      ? t("tokensPage.patterns.outside")
      : value === null
        ? t("tokensPage.patterns.unpriced")
        : metric === "cost"
          ? formatUsd(value, i18n.language)
          : formatAmount(value, i18n.language);
    const note =
      metric === "cost" && totals.unpricedTokens > 0 && value !== null
        ? ` · ${ut("unpricedCount", { tokens: formatAmount(totals.unpricedTokens, i18n.language) })}`
        : "";
    return `${format.weekday(weekday)} ${format.slot(hour)} · ${t("tokensPage.patterns.mean", { metric: metricLabel(metric) })} ${text}${note}`;
  };
  return (
    <>
      <div className={styles.readout}>
        <Clock3 size={15} aria-hidden />
        {active === null && !!peak.value && <strong>{t("tokensPage.patterns.peakHour")}</strong>}
        <span>
          {active === null && !peak.value
            ? metric === "cost" && data.totals.unpricedTokens === data.totals.totalTokens
              ? t("tokensPage.noPrice")
              : formatUsd(0, i18n.language)
            : describe(active === null ? peak : cells[active]!)}
        </span>
      </div>
      <div className={styles.week}>
        <div className={styles.weekLabels} aria-hidden>
          {WEEK.map((day) => (
            <span key={day}>{format.weekday(day)}</span>
          ))}
        </div>
        <div className={styles.scroll}>
          <div className={styles.weekBody}>
            <div className={styles.labels} aria-hidden>
              {HOURS.map((hour) => (
                <span key={hour}>{hour % 3 === 0 && format.hour(hour)}</span>
              ))}
            </div>
            <div
              className={styles.timeGrid}
              onKeyDown={(event) => moveCell(event, 1, 24)}
              onPointerLeave={() => setActive(null)}
              onBlur={() => setActive(null)}
            >
              {cells.map((cell, index) => {
                const highlight = () => setActive(index);
                return (
                  <button
                    key={index}
                    type="button"
                    className={styles.cell}
                    aria-label={describe(cell)}
                    data-level={cell.count ? heatLevel(cell.value, peak.value ?? 0) : "outside"}
                    data-current={active === index}
                    tabIndex={index === 0 ? 0 : -1}
                    onFocus={highlight}
                    onPointerEnter={highlight}
                    onClick={highlight}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <div className={styles.footer}>
        <span>{t("tokensPage.patterns.average")}</span>
        <HeatScale unpriced={metric === "cost" && data.totals.unpricedTokens > 0} />
      </div>
    </>
  );
}

/** 单日只查询这一天,不把全年的逐日小时明细传到客户端。 */
function DayHours({
  params,
  date,
  ...props
}: Omit<Props, "data"> & { readonly date: string; readonly dimension: Dimension }) {
  const { t } = useTranslation();
  const query = useMemo(
    () => ({
      ...params,
      ...rangeBounds(
        { id: "custom", offset: 0, custom: { from: date, to: date } },
        params.to,
        params.tzOffsetMinutes,
      ),
    }),
    [params, date],
  );
  const { data, error, loading } = useUsageSummary(query, true);
  if (error || loading || !data || !("hours" in data))
    return (
      <div className={styles.message} role="status">
        {error ?? t("tokensPage.loading")}
      </div>
    );
  return <HourlyChart data={data} {...props} />;
}

export default function UsagePatterns({ data, params, metric, labelOf, markOf }: Props) {
  const { t } = useTranslation();
  const format = useCalendarFormat();
  const [selected, setSelected] = useState<string | null>(null);
  const rangeKey = `${data.from}-${data.to}`;
  const [previousRange, setPreviousRange] = useState(rangeKey);
  if (previousRange !== rangeKey) {
    setPreviousRange(rangeKey);
    setSelected(null);
  }
  const [mode, setMode] = useState<"hourly" | "weekly">("hourly");
  const [dimension, setDimension] = useState<Dimension>("agent");
  const view = selected ? "hourly" : mode;
  const hourProps = { metric, dimension, labelOf, markOf };
  const title = t("tokensPage.patterns.distribution");
  return (
    <FadeIn fill>
      <div className={styles.root} data-metric={metric}>
        <ActivityCalendar
          key={rangeKey}
          data={data}
          metric={metric}
          labelOf={labelOf}
          markOf={markOf}
          selected={selected}
          onSelect={setSelected}
        />
        <section className={`${styles.panel} ${styles.distribution}`} aria-label={title}>
          <div className={styles.heading}>
            <h2>{title}</h2>
            {selected && (
              <Button
                size="sm"
                onClick={() => setSelected(null)}
                aria-label={t("tokensPage.patterns.clearDay")}
              >
                {format.date(selected)}
                <X size={13} />
              </Button>
            )}
            <div className={styles.controls}>
              <SegmentedControl
                value={view}
                label={title}
                onChange={(next) => {
                  setSelected(null);
                  setMode(next);
                }}
                options={(["hourly", "weekly"] as const).map((id) => ({
                  value: id,
                  label: t(`tokensPage.patterns.${id}`),
                }))}
              />
              {view === "hourly" && (
                <SegmentedControl
                  value={dimension}
                  onChange={setDimension}
                  label={t("tokensPage.dimension")}
                  options={(["agent", "model", "project"] as const).map((id) => ({
                    value: id,
                    label: t(`tokensPage.filter.${id}`),
                  }))}
                />
              )}
            </div>
          </div>
          {view === "weekly" ? (
            <WeekGrid data={data} metric={metric} />
          ) : selected ? (
            <DayHours key={selected} params={params} date={selected} {...hourProps} />
          ) : (
            <HourlyChart data={data} {...hourProps} />
          )}
        </section>
      </div>
    </FadeIn>
  );
}
