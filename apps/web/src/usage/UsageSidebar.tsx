import type { UsageCreditTotals, UsageTotals } from "@zulv/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Boxes, Folder, RefreshCw, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { useHistoryNav } from "../layout/historyNav.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { UncountedAgents, type UncountedAgent } from "./UncountedAgents.tsx";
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
  /** 这段时间跑过、但没有计入 token 的 agent。 */
  readonly uncounted: ReadonlyArray<UncountedAgent>;
  readonly onCredits: () => void;
  readonly filters: Record<Dimension, Selection>;
  readonly onSelect: (id: Dimension, selection: Selection) => void;
  readonly filtered: boolean;
  readonly onReset: () => void;
  readonly loading: boolean;
  readonly onRefresh: () => void;
  readonly totals: UsageTotals | null;
  readonly metric: Metric;
  readonly onMetric: (metric: Metric) => void;
  /** 主页面:同样筛选下点数那部分折算的金额(总量卡片据此加上并标出来)。 */
  readonly credits?: UsageCreditTotals | undefined;
  /** 顶行的标题和返回;不给就是用量统计本身(回上一条历史记录)。 */
  readonly title?: string;
  readonly onBack?: () => void;
  /** 筛选和总量之间的一块(主页面是点数页的入口,点数页是每点价格)。 */
  readonly extra?: ReactNode;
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
  uncounted,
  onCredits,
  filters,
  onSelect,
  filtered,
  onReset,
  loading,
  onRefresh,
  totals,
  metric,
  onMetric,
  credits,
  title,
  onBack,
  extra,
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
      <div className={styles.providers}>
        <UsageChoices
          inline
          title={t("tokensPage.filter.agent")}
          options={options.agent}
          selection={filters.agent}
          onChange={(next) => onSelect("agent", next)}
          footer={<UncountedAgents agents={uncounted} onCredits={onCredits} />}
        />
      </div>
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
            if (onBack !== undefined) return onBack();
            // 回上一条历史记录(通常是点进来之前的那条对话);直接打开 `/tokens` 时才回首页
            if (canGoBack) back();
            else void navigate({ to: "/" });
          }}
        >
          <ArrowLeft size={14} />
          <span>{title ?? t("tokensPage.title")}</span>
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
        {extra}
        <UsageSummary totals={totals} metric={metric} onMetric={onMetric} credits={credits} />
      </div>
    </aside>
  );
}
