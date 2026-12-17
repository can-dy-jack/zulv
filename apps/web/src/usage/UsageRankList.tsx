import type { UsageGroup, UsageTotals } from "@zulv/contracts";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import type { UsageOption } from "./UsageMultiFilter.tsx";
import {
  cacheHitRate,
  costText,
  formatPercent,
  formatTokens,
  metricValue,
  type Metric,
} from "./usageFormat.ts";
import styles from "./UsageRankList.module.css";

const PAGE_SIZE = 10;

interface Props<T extends string> {
  readonly dimension: T;
  readonly tabs: ReadonlyArray<{ value: T; label: string; count: number }>;
  readonly onDimension: (value: T) => void;
  readonly options: ReadonlyArray<UsageOption>;
  readonly groups: ReadonlyArray<UsageGroup>;
  readonly totals: UsageTotals;
  readonly metric: Metric;
  readonly onPick: (key: string) => void;
}

export function UsageRankList<T extends string>({
  dimension,
  tabs,
  onDimension,
  options,
  groups,
  totals,
  metric,
  onPick,
}: Props<T>) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const labels = new Map(options.map((item) => [item.value, item]));
  const search = query.trim().toLowerCase();
  const total = metricValue(totals, metric);
  const ranked = groups
    .map((group) => {
      const key = group.key ?? "";
      const option = labels.get(key);
      return {
        group,
        key,
        label: option?.label ?? key,
        icon: option?.icon,
        value: metricValue(group, metric),
      };
    })
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const results = ranked.filter(({ label }) => label.toLowerCase().includes(search));
  const pages = Math.ceil(results.length / PAGE_SIZE);
  const start = page * PAGE_SIZE;
  const active = tabs.find((tab) => tab.value === dimension);
  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <SegmentedControl
          label={t("tokensPage.dimension")}
          value={dimension}
          onChange={onDimension}
          options={tabs.map(({ value, label, count }) => ({
            value,
            label: (
              <>
                {label} <span className={styles.count}>{count}</span>
              </>
            ),
          }))}
        />
        <label className={styles.search}>
          <Search size={14} />
          <input
            type="search"
            placeholder={t("tokensPage.search")}
            aria-label={t("tokensPage.search")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </label>
      </div>
      <div className={styles.head}>
        <span>{active?.label}</span>
        <span className={styles.share}>
          {t("tokensPage.share", { metric: t(`tokensPage.metric.${metric}`) })}
        </span>
        <span className={styles.turns}>{t("tokensPage.turns")}</span>
        <span className={styles.hit}>{t("tokensPage.cacheHit")}</span>
        <span data-active={metric === "tokens"}>
          {t("tokensPage.total")}
          {metric === "tokens" && " ↓"}
        </span>
        <span data-active={metric === "cost"}>
          {t("tokensPage.cost")}
          {metric === "cost" && " ↓"}
        </span>
      </div>
      {results.slice(start, start + PAGE_SIZE).map(({ key, label, icon, group, value }) => {
        const rate = cacheHitRate(group);
        const fraction = total && value !== null ? value / total : null;
        return (
          <button
            type="button"
            key={key}
            className={styles.row}
            title={`${t("tokensPage.onlyThis")}: ${label}`}
            onClick={() => onPick(key)}
          >
            <span className={styles.name}>
              {icon}
              <span>{label}</span>
            </span>
            <span className={styles.share}>
              <span className={styles.track}>
                <span style={{ width: `${(fraction ?? 0) * 100}%` }} />
              </span>
              {fraction === null ? "—" : formatPercent(fraction, locale)}
            </span>
            <span className={styles.turns}>{group.turns.toLocaleString(locale)}</span>
            <span className={styles.hit}>{rate === null ? "—" : formatPercent(rate, locale)}</span>
            <span
              data-active={metric === "tokens"}
              title={group.totalTokens.toLocaleString(locale)}
            >
              {formatTokens(group.totalTokens, locale)}
            </span>
            <span data-active={metric === "cost"}>
              {costText(group, locale)}
              {group.unpricedTokens > 0 && (
                <small
                  title={t("tokensPage.unpricedHint", {
                    tokens: formatTokens(group.unpricedTokens, locale),
                  })}
                >
                  *
                </small>
              )}
            </span>
          </button>
        );
      })}
      {results.length === 0 && <div className={styles.none}>{t("tokensPage.noMatch")}</div>}
      {pages > 1 && (
        <div className={styles.pager}>
          {start + 1}–{Math.min(start + PAGE_SIZE, results.length)} / {results.length}
          <Button
            size="sm"
            icon
            aria-label={t("tokensPage.previous")}
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft size={14} />
          </Button>
          <Button
            size="sm"
            icon
            aria-label={t("tokensPage.next")}
            disabled={page + 1 >= pages}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight size={14} />
          </Button>
        </div>
      )}
    </div>
  );
}
