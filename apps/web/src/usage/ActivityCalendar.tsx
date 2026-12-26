import type { UsagePatternsResult } from "@zulv/contracts";
import { CalendarDays, ChevronLeft, ChevronRight, Flame, Trophy } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useCalendarFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { calendarPage, heatLevel, WEEK } from "./patterns.ts";
import { costText, formatPercent, metricValue, type Metric } from "./usageFormat.ts";
import { useAmountFormat, useMetricLabel, useUnitText } from "./usageUnit.tsx";
import { MarkIcon, type UsageMark } from "./usageMark.tsx";
import type { Dimension } from "./usageSeries.ts";
import styles from "./UsagePatterns.module.css";

interface Props {
  readonly data: UsagePatternsResult;
  readonly metric: Metric;
  readonly labelOf: (dimension: Dimension, key: string) => string;
  readonly markOf: (dimension: Dimension, key: string) => UsageMark | undefined;
  readonly selected: string | null;
  readonly onSelect: (date: string | null) => void;
}

/** 每个网格只占一个 Tab 停靠点。箭头在单元格间移动。 */
export function moveCell(event: KeyboardEvent<HTMLElement>, horizontal: number, vertical: number) {
  const step = {
    ArrowLeft: -horizontal,
    ArrowRight: horizontal,
    ArrowUp: -vertical,
    ArrowDown: vertical,
  }[event.key];
  if (!step || !(event.target instanceof HTMLButtonElement)) return;
  event.preventDefault();
  const cells = Array.from(event.currentTarget.querySelectorAll("button"));
  const next = cells[cells.indexOf(event.target) + step];
  if (next) {
    event.target.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  }
}

export function HeatScale({ unpriced }: { readonly unpriced: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={styles.scale}>
      {unpriced && (
        <>
          <i data-level="unpriced" />
          {t("tokensPage.patterns.unpriced")}
        </>
      )}
      <span>{t("tokensPage.patterns.less")}</span>
      {[0, 1, 2, 3, 4, 5].map((level) => (
        <i key={level} data-level={level} />
      ))}
      {t("tokensPage.patterns.more")}
    </div>
  );
}

export default memo(function ActivityCalendar({
  data,
  metric,
  selected,
  onSelect,
  labelOf,
  markOf,
}: Props) {
  const { t, i18n } = useTranslation();
  const formatAmount = useAmountFormat();
  const ut = useUnitText();
  const metricLabel = useMetricLabel();
  const format = useCalendarFormat();
  const first = Number(data.from.slice(0, 4));
  const last = Number(data.to.slice(0, 4));
  const [year, setYear] = useState(last);
  const { paged, dates, weeks, compact, months } = useMemo(
    () => calendarPage(data.from, data.to, year),
    [data.from, data.to, year],
  );
  const days = useMemo(() => new Map(data.days.map((day) => [day.date, day])), [data]);
  const picked = selected ? days.get(selected) : null;
  const max = data.days.reduce((peak, day) => Math.max(peak, metricValue(day, metric) ?? 0), 0);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [dates]);
  const flip = (delta: number) => {
    onSelect(null);
    setYear(year + delta);
  };
  const metrics = [
    { key: "active", count: data.days.length, Icon: CalendarDays },
    { key: "longest", count: data.longest, Icon: Trophy },
    { key: "streak", count: data.streak, Icon: Flame },
  ] as const;
  const columns = compact ? 7 : weeks;
  const gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
  const metricName = metricLabel(metric);
  const heading = t("tokensPage.patterns.calendar");
  return (
    <section className={styles.panel} aria-label={heading}>
      <div className={styles.heading}>
        <h2>{heading}</h2>
        <span className={styles.period}>
          {format.date(data.from)}
          {data.from !== data.to && ` – ${format.date(data.to)}`}
        </span>
        {paged && (
          <div className={styles.pager} role="group" aria-label={t("tokensPage.patterns.year")}>
            <Button
              size="sm"
              variant="ghost"
              icon
              disabled={year <= first}
              onClick={() => flip(-1)}
              aria-label={t("tokensPage.previous")}
            >
              <ChevronLeft size={15} />
            </Button>
            {year}
            <Button
              size="sm"
              variant="ghost"
              icon
              disabled={year >= last}
              onClick={() => flip(1)}
              aria-label={t("tokensPage.next")}
            >
              <ChevronRight size={15} />
            </Button>
          </div>
        )}
      </div>
      <dl className={styles.stats}>
        {metrics.map(({ key, count, Icon }) => (
          <div key={key}>
            <dt>
              <Icon size={15} aria-hidden />
              {t(`tokensPage.patterns.${key}`)}
            </dt>
            <dd>{t("tokensPage.patterns.days", { count })}</dd>
          </div>
        ))}
      </dl>
      <div className={styles.calendar} data-compact={compact}>
        {!compact && (
          <div className={styles.weekLabels} aria-hidden>
            {WEEK.map((i) => (
              <span key={i}>{i % 2 === 0 && format.weekday(i)}</span>
            ))}
          </div>
        )}
        <div className={styles.scroll} ref={scroller}>
          <div style={{ minWidth: compact ? 0 : weeks * 15 }}>
            <div aria-hidden className={styles.labels} style={{ gridTemplateColumns }}>
              {compact
                ? WEEK.map((i) => <span key={i}>{format.weekday(i)}</span>)
                : months.map(({ date, week }) => (
                    <span key={date} style={{ gridColumn: week + 1 }}>
                      {format.month(date)}
                    </span>
                  ))}
            </div>
            <div
              className={styles.days}
              style={{ gridTemplateColumns }}
              key={year}
              onKeyDown={(event) => moveCell(event, compact ? 1 : 7, compact ? 7 : 1)}
            >
              {dates.map(({ date, week, weekday }, index) => {
                const day = days.get(date);
                const amount = day ? metricValue(day, metric) : 0;
                const amountText = !day
                  ? t("tokensPage.patterns.noUsage")
                  : metric === "cost"
                    ? costText(day, i18n.language)
                    : formatAmount(day.totalTokens, i18n.language);
                const title = `${format.date(date)} · ${format.weekday(weekday)}`;
                const cell = (
                  <button
                    type="button"
                    key={date}
                    className={styles.cell}
                    data-level={heatLevel(amount, max)}
                    data-date={date}
                    style={{
                      gridColumn: (compact ? weekday : week) + 1,
                      gridRow: (compact ? week : weekday) + 1,
                    }}
                    tabIndex={index === dates.length - 1 ? 0 : -1}
                    aria-label={`${title} · ${metricName} · ${amountText}`}
                    aria-pressed={selected === date}
                    title={!day ? `${title} · ${amountText}` : undefined}
                    onClick={() => onSelect(selected === date ? null : date)}
                  >
                    {compact && (
                      <>
                        <span>{date.slice(5)}</span>
                        <strong>{day ? amountText : "–"}</strong>
                      </>
                    )}
                  </button>
                );
                if (!day) return cell;
                return (
                  <Tooltip key={date} trigger={cell} delayDuration={100} side="top">
                    <div className={styles.detail}>
                      <strong>{title}</strong>
                      <span>
                        {formatAmount(day.totalTokens, i18n.language)} {metricLabel("tokens")} ·{" "}
                        {costText(day, i18n.language)} ·{" "}
                        {t("tokensPage.turnsCount", { count: day.turns, turns: day.turns })}
                      </span>
                      {day.unpricedTokens > 0 && (
                        <span>
                          {ut("unpricedCount", {
                            tokens: formatAmount(day.unpricedTokens, i18n.language),
                          })}
                        </span>
                      )}
                      {day.agents.map((agent) => {
                        const value = metricValue(agent, metric);
                        const mark = markOf("agent", agent.key ?? "");
                        return (
                          <div key={agent.key}>
                            <span className={styles.detailName}>
                              {mark && <MarkIcon mark={mark} size="xs" />}
                              {labelOf("agent", agent.key ?? "")}
                            </span>
                            <b>
                              {amount && value !== null
                                ? formatPercent(value / amount, i18n.language)
                                : "–"}
                            </b>
                          </div>
                        );
                      })}
                    </div>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <div className={styles.footer}>
        <span>
          {picked ? (
            <>
              {formatAmount(picked.totalTokens, i18n.language)} {metricLabel("tokens")} ·{" "}
              {costText(picked, i18n.language)} ·{" "}
              {t("tokensPage.turnsCount", { count: picked.turns, turns: picked.turns })}
            </>
          ) : (
            t(selected ? "tokensPage.patterns.noUsage" : "tokensPage.patterns.instruction")
          )}
        </span>
        <HeatScale unpriced={metric === "cost" && data.totals.unpricedTokens > 0} />
      </div>
    </section>
  );
});
