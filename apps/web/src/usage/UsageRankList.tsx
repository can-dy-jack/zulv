import type { UsageGroup, UsageModelSource, UsageTotals } from "@zulv/contracts";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search, SearchX } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { MarkIcon } from "./usageMark.tsx";
import type { UsageOption } from "./UsageMultiFilter.tsx";
import { useAmountFormat, useMetricLabel, useUnitText, useUsageSource } from "./usageUnit.tsx";
import { cacheHitRate, costText, formatPercent, metricValue, type Metric } from "./usageFormat.ts";
import { seriesColorIndex, useSeriesColors } from "./useSeriesColors.ts";
import styles from "./UsageRankList.module.css";

const PAGE_SIZE = 10;
type SortKey = "name" | "share" | "turns" | "hit" | "tokens" | "cost";
type SortDir = "asc" | "desc";
/** 模型分组带 `sources`:悬停名字能看到合进了哪些。 */
type RankGroup = UsageGroup & { readonly sources?: ReadonlyArray<UsageModelSource> };

interface Props<T extends string> {
  readonly dimension: T;
  readonly tabs: ReadonlyArray<{ value: T; label: string; count: number }>;
  readonly onDimension: (value: T) => void;
  readonly options: ReadonlyArray<UsageOption>;
  readonly groups: ReadonlyArray<RankGroup>;
  readonly agentOf: (agentId: string) => UsageOption;
  readonly totals: UsageTotals;
  readonly metric: Metric;
  readonly onPick: (key: string) => void;
}

interface RankedRow {
  readonly group: RankGroup;
  readonly key: string;
  readonly label: string;
  readonly icon: ReactNode;
  /** 当前统计口径下的值(用于占比和排序)。 */
  readonly value: number | null;
  readonly rate: number | null;
  readonly cost: number | null;
}

export function UsageRankList<T extends string>({
  dimension,
  tabs,
  onDimension,
  options,
  groups,
  agentOf,
  totals,
  metric,
  onPick,
}: Props<T>) {
  const { t, i18n } = useTranslation();
  const formatAmount = useAmountFormat();
  const metricLabel = useMetricLabel();
  const ut = useUnitText();
  // 点数没有缓存一说:不出缓存命中率那一列
  const credits = useUsageSource() === "credits";
  const locale = i18n.language;
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ readonly key: SortKey; readonly dir: SortDir } | null>(null);
  const sortKey = sort?.key ?? metric;
  const sortDir = sort?.dir ?? "desc";
  const labels = new Map(options.map((item) => [item.value, item]));
  const search = query.trim().toLowerCase();
  const total = metricValue(totals, metric);
  const colors = useSeriesColors();
  const colorIndex = seriesColorIndex(groups);
  const ranked: RankedRow[] = groups.map((group) => {
    const key = group.key ?? "";
    const option = labels.get(key);
    return {
      group,
      key,
      label: option?.label ?? key,
      icon: option?.icon,
      value: metricValue(group, metric),
      rate: cacheHitRate(group),
      cost: metricValue(group, "cost"),
    };
  });
  const results = ranked.filter(({ label }) => label.toLowerCase().includes(search));
  const valueOf = (row: RankedRow, key: SortKey): string | number | null => {
    switch (key) {
      case "name":
        return row.label;
      case "share":
        return row.value;
      case "turns":
        return row.group.turns;
      case "hit":
        return row.rate;
      case "tokens":
        return row.group.totalTokens;
      case "cost":
        return row.cost;
    }
  };
  const sorted = [...results].sort((a, b) => {
    const av = valueOf(a, sortKey);
    const bv = valueOf(b, sortKey);
    if (av === null && bv === null) return a.key.localeCompare(b.key);
    if (av === null) return 1;
    if (bv === null) return -1;
    const diff =
      typeof av === "string"
        ? av.localeCompare(String(bv), locale, { sensitivity: "base", numeric: true })
        : (av as number) - (bv as number);
    if (diff !== 0) return sortDir === "asc" ? diff : -diff;
    return a.key.localeCompare(b.key);
  });
  const pages = Math.ceil(sorted.length / PAGE_SIZE);
  const currentPage = Math.min(page, Math.max(0, pages - 1));
  const start = currentPage * PAGE_SIZE;
  const active = tabs.find((tab) => tab.value === dimension);
  const unpriced = results.some((row) => row.group.unpricedTokens > 0);
  const toggleSort = (key: SortKey) => {
    setPage(0);
    setSort((current) => {
      const currentKey = current?.key ?? metric;
      const currentDir = current?.dir ?? "desc";
      return currentKey === key
        ? { key, dir: currentDir === "desc" ? "asc" : "desc" }
        : { key, dir: "desc" };
    });
  };
  const header = (key: SortKey, label: string, className?: string) => {
    const activeSort = sortKey === key;
    const Icon = sortDir === "asc" ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        className={
          className === undefined ? styles.headButton : `${styles.headButton} ${className}`
        }
        data-active={activeSort || undefined}
        title={t("tokensPage.sortBy", { column: label })}
        onClick={() => toggleSort(key)}
      >
        <span>{label}</span>
        {activeSort && <Icon size={12} strokeWidth={2} aria-hidden />}
      </button>
    );
  };
  // 每个来源两行:agent 和当前口径的量,下面是原来记的名字(带渠道前缀,可能很长)
  const sourceList = (sources: ReadonlyArray<UsageModelSource>) => (
    <span className={styles.sources}>
      {sources.map((source) => {
        const agent = agentOf(source.agentId);
        return (
          <Fragment key={JSON.stringify([source.agentId, source.model])}>
            <span className={styles.sourceAgent}>
              {agent.mark && <MarkIcon mark={agent.mark} size="xs" />}
              {agent.label}
            </span>
            <span className={styles.sourceValue}>
              {metric === "cost"
                ? costText(source, locale)
                : formatAmount(source.totalTokens, locale)}
            </span>
            <span className={styles.sourceModel}>
              {source.model ?? t("tokensPage.unknownModel")}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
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
      <div className={styles.scroll} data-no-hit={credits || undefined}>
        <div className={styles.head}>
          {header("name", active?.label ?? "")}
          {header("share", t("tokensPage.share", { metric: metricLabel(metric) }), styles.share)}
          {header("turns", t("tokensPage.turns"), styles.turns)}
          {!credits && header("hit", t("tokensPage.cacheHit"), styles.hit)}
          {header("tokens", ut("total"))}
          {header("cost", t("tokensPage.cost"))}
        </div>
        {sorted
          .slice(start, start + PAGE_SIZE)
          .map(({ key, label, icon, group, value, rate: hit }) => {
            const fraction = total && value !== null ? value / total : null;
            const color = colors[colorIndex.get(key)! % colors.length];
            // 空 title 盖掉整行的原生提示,免得和下面的明细叠在一起
            const name = (
              <span className={styles.name} title={group.sources && ""}>
                {icon}
                <span>{label}</span>
              </span>
            );
            return (
              <button
                type="button"
                key={key}
                className={styles.row}
                title={`${t("tokensPage.onlyThis")}: ${label}`}
                onClick={() => onPick(key)}
              >
                {group.sources ? (
                  <Tooltip trigger={name} align="start">
                    {sourceList(group.sources)}
                  </Tooltip>
                ) : (
                  name
                )}
                <span className={styles.share}>
                  <span className={styles.track}>
                    <span style={{ width: `${(fraction ?? 0) * 100}%`, color }} />
                  </span>
                  <span>{fraction === null ? "—" : formatPercent(fraction, locale)}</span>
                </span>
                <span className={styles.turns}>{group.turns.toLocaleString(locale)}</span>
                {!credits && (
                  <span className={styles.hit}>
                    {hit === null ? "—" : formatPercent(hit, locale)}
                  </span>
                )}
                <span
                  data-active={metric === "tokens"}
                  title={group.totalTokens.toLocaleString(locale)}
                >
                  {formatAmount(group.totalTokens, locale)}
                </span>
                <span data-active={metric === "cost"}>
                  {costText(group, locale)}
                  {group.unpricedTokens > 0 && (
                    <small
                      title={ut("unpricedHint", {
                        tokens: formatAmount(group.unpricedTokens, locale),
                      })}
                    >
                      *
                    </small>
                  )}
                </span>
              </button>
            );
          })}
        {sorted.length === 0 && (
          <div className={styles.none}>
            <SearchX size={22} strokeWidth={1.5} aria-hidden />
            <span>{t("tokensPage.noMatch")}</span>
          </div>
        )}
      </div>
      {(unpriced || pages > 1) && (
        <div className={styles.footer}>
          {unpriced ? (
            <span className={styles.note}>{t("tokensPage.unpricedNote")}</span>
          ) : (
            <span />
          )}
          {pages > 1 && (
            <div className={styles.pager}>
              {start + 1}–{Math.min(start + PAGE_SIZE, sorted.length)} / {sorted.length}
              <Button
                size="sm"
                icon
                aria-label={t("tokensPage.previous")}
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronLeft size={14} />
              </Button>
              <Button
                size="sm"
                icon
                aria-label={t("tokensPage.next")}
                disabled={currentPage + 1 >= pages}
                onClick={() => setPage(currentPage + 1)}
              >
                <ChevronRight size={14} />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
