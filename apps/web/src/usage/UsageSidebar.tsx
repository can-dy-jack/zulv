import type { UsageTotals } from "@zulv/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Boxes, Folder, RefreshCw, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { useHistoryNav } from "../layout/historyNav.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { UsageChoices, UsageMultiFilter, type UsageOption } from "./UsageMultiFilter.tsx";
import { UsageSummary } from "./UsageSummary.tsx";
import { UsageTimeFilter } from "./UsageTimeFilter.tsx";
import type { Metric } from "./usageFormat.ts";
import { rangeDates, type UsageRange } from "./usageRange.ts";
import type { Selection } from "./usageSelection.ts";
import type { Dimension } from "./usageSeries.ts";
import styles from "./UsageSidebar.module.css";

interface Props {
  readonly patterns: boolean;
  readonly narrow: boolean;
  readonly range: UsageRange;
  readonly onRange: (range: UsageRange) => void;
  readonly now: number;
  readonly tzOffsetMinutes: number;
  readonly earliest: number | null;
  readonly options: Record<Dimension, ReadonlyArray<UsageOption>>;
  readonly filters: Record<Dimension, Selection>;
  readonly onSelect: (id: Dimension, selection: Selection) => void;
  readonly filtered: boolean;
  readonly onReset: () => void;
  readonly loading: boolean;
  readonly onRefresh: () => void;
  readonly totals: UsageTotals | null;
  readonly metric: Metric;
  readonly onMetric: (metric: Metric) => void;
}

/**
 * 用量页的侧栏(宽度和主界面的侧栏共用,见 `layout/ShellLayout`)。顶行在红绿灯右边:
 * 返回和标题合成一个按钮,刷新靠右;下面依次是时间范围、Agent 多选、模型和项目筛选、总量(带 Token / 金额切换)。
 */
export function UsageSidebar({
  patterns,
  narrow,
  range,
  onRange,
  now,
  tzOffsetMinutes,
  earliest,
  options,
  filters,
  onSelect,
  filtered,
  onReset,
  loading,
  onRefresh,
  totals,
  metric,
  onMetric,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { canGoBack, back } = useHistoryNav();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { from, to } = rangeDates(range, now, tzOffsetMinutes);
  const rangeLabel =
    range.offset === 0 && range.id !== "custom"
      ? t(`tokensPage.range.${range.id}`)
      : from === to
        ? to
        : `${from} – ${to}`;
  const choices = (
    <div className={styles.choices}>
      <UsageTimeFilter
        patterns={patterns}
        range={range}
        onRange={onRange}
        now={now}
        tzOffsetMinutes={tzOffsetMinutes}
        earliest={earliest}
      />
      <UsageChoices
        inline
        title={t("tokensPage.filter.agent")}
        options={options.agent}
        selection={filters.agent}
        onChange={(next) => onSelect("agent", next)}
      />
      <div className={styles.bottom}>
        {(["model", "project"] as const).map((id) => (
          <UsageMultiFilter
            key={id}
            icon={id === "model" ? <Boxes size={14} /> : <Folder size={14} />}
            title={t(`tokensPage.filter.${id}`)}
            options={options[id]}
            selection={filters[id]}
            onChange={(next) => onSelect(id, next)}
          />
        ))}
        {filtered && (
          <Button size="sm" variant="ghost" className={styles.reset} onClick={onReset}>
            <RotateCcw size={13} />
            {t("tokensPage.reset")}
          </Button>
        )}
      </div>
    </div>
  );
  return (
    <aside className={styles.sidebar} aria-label={t("tokensPage.filters")}>
      <header className={styles.header}>
        <Button
          variant="ghost"
          className={styles.back}
          title={t("tokensPage.back")}
          onClick={() => {
            // 回上一条历史记录(通常是点进来之前的那条对话);直接打开 `/tokens` 时才回首页
            if (canGoBack) back();
            else void navigate({ to: "/" });
          }}
        >
          <ArrowLeft size={14} />
          <span>{t("tokensPage.title")}</span>
        </Button>
        {narrow && (
          <Button
            size="sm"
            className={styles.filterTrigger}
            aria-label={`${t("tokensPage.filters")}: ${rangeLabel}`}
            onClick={() => setFiltersOpen(true)}
          >
            <SlidersHorizontal size={14} />
            <span>{rangeLabel}</span>
          </Button>
        )}
        <Button
          variant="ghost"
          icon
          aria-label={t("tokensPage.refresh")}
          title={t("tokensPage.refresh")}
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw size={14} className={loading ? styles.spinning : undefined} />
        </Button>
      </header>
      <div className={styles.body} data-density="compact">
        {narrow ? (
          <Dialog open={filtersOpen} onOpenChange={setFiltersOpen} title={t("tokensPage.filters")}>
            {choices}
          </Dialog>
        ) : (
          choices
        )}
        <UsageSummary totals={totals} metric={metric} onMetric={onMetric} />
      </div>
    </aside>
  );
}
