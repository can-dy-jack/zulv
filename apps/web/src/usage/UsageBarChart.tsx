import type { UsageSummaryResult, UsageTotals } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import {
  costText,
  formatPercent,
  formatTokens,
  formatUsd,
  metricValue,
  type Metric,
} from "./usageFormat.ts";
import styles from "./UsageBarChart.module.css";

// 推理已包含在输出里；各段与右侧图例共用颜色，不按 agent 数量分配颜色。
const parts = ["input", "cacheRead", "cacheWrite", "output"] as const;
const color = (key: (typeof parts)[number]) => `var(--${key})`;

interface Props {
  readonly data: UsageSummaryResult;
  readonly metric: Metric;
  readonly onChange: (metric: Metric) => void;
  readonly allTime: boolean;
}

export function UsageBarChart({ data, metric, onChange, allTime }: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  // “全部”由服务端从 epoch 补空日，只显示第一条有效记录以后的部分。
  const days = allTime
    ? data.byDay.slice(
        Math.max(
          0,
          data.byDay.findIndex((day) => day.turns > 0),
        ),
      )
    : data.byDay;
  const max = days.reduce((peak, day) => Math.max(peak, metricValue(day, metric) ?? 0), 0);
  const active = days.filter((day) => day.turns > 0);
  const step = Math.max(1, Math.ceil(days.length / 6));
  const axis = (value: number) =>
    metric === "tokens" ? formatTokens(value, locale) : formatUsd(value, locale);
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
        ) : active.length <= 3 ? (
          <div className={styles.sparse}>
            {active.map((day) => {
              const amount = metricValue(day, metric);
              return (
                <div key={day.date}>
                  <div className={styles.day}>
                    <time>{day.date}</time>
                    <span>
                      {metric === "tokens"
                        ? `${day.totalTokens.toLocaleString(locale)} ${t("tokensPage.metric.tokens")}`
                        : costText(day, locale)}
                    </span>
                  </div>
                  <div className={styles.track}>
                    <div
                      className={styles.strip}
                      style={{ width: `${max ? ((amount ?? 0) / max) * 100 : 0}%` }}
                    >
                      {metric === "tokens" && <Segments totals={day} />}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={styles.plot}>
            <div className={styles.scale}>
              {[1, 0.75, 0.5, 0.25, 0].map((factor) => (
                <span key={factor}>{max || !factor ? axis(max * factor) : ""}</span>
              ))}
            </div>
            <div className={styles.scroll}>
              <div className={styles.bars} style={{ minWidth: days.length * 5 }}>
                {days.map((day, index) => {
                  const amount = metricValue(day, metric);
                  const text =
                    metric === "tokens"
                      ? `${day.totalTokens.toLocaleString(locale)} ${t("tokensPage.metric.tokens")}`
                      : costText(day, locale);
                  const label = `${day.date} · ${text}${metric === "cost" && day.unpricedTokens > 0 ? ` · ${t("tokensPage.partlyUnpriced")}` : ""}`;
                  return (
                    <div
                      className={styles.slot}
                      key={day.date}
                      title={label}
                      aria-label={label}
                      role="img"
                    >
                      <div
                        className={styles.stack}
                        data-empty={!amount}
                        data-unknown={amount === null}
                        style={{ height: `${max ? ((amount ?? 0) / max) * 100 : 0}%` }}
                      >
                        {metric === "tokens" && !!amount && <Segments totals={day} />}
                      </div>
                      {index % step === 0 && (
                        <time
                          dateTime={day.date}
                          data-secondary={index % (2 * step) !== 0}
                          className={styles.tick}
                        >
                          {day.date.slice(5)}
                        </time>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>
      <Composition totals={data.totals} />
    </div>
  );
}

function Segments({ totals }: { readonly totals: UsageTotals }) {
  return parts.map(
    (key) =>
      totals[key] > 0 && <span key={key} style={{ flex: totals[key], background: color(key) }} />,
  );
}

function Composition({ totals }: { readonly totals: UsageTotals }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const slices = parts.map((key) => ({
    key,
    ratio: totals.totalTokens ? totals[key] / totals.totalTokens : 0,
  }));
  return (
    <section className={styles.composition}>
      <h2>{t("tokensPage.composition")}</h2>
      <div className={styles.body}>
        <div className={styles.donut}>
          <svg viewBox="0 0 100 100" aria-hidden>
            {slices.map(({ key, ratio }, index) => {
              const start = slices.slice(0, index).reduce((sum, slice) => sum + slice.ratio, 0);
              return (
                <circle
                  key={key}
                  cx="50"
                  cy="50"
                  r="42"
                  fill="none"
                  strokeWidth="12"
                  stroke={color(key)}
                  pathLength="100"
                  strokeDasharray={`${ratio * 100} 100`}
                  strokeDashoffset={-start * 100}
                />
              );
            })}
          </svg>
          <strong>{formatTokens(totals.totalTokens, locale)}</strong>
        </div>
        <dl className={styles.legend}>
          {slices.map(({ key, ratio }) => (
            <div key={key} title={totals[key].toLocaleString(locale)}>
              <dt>
                <i style={{ background: color(key) }} />
                {t(`tokensPage.parts.${key}`)}
              </dt>
              <dd>{formatTokens(totals[key], locale)}</dd>
              <dd>{formatPercent(ratio, locale)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
