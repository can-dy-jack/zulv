import type { UsageTotals } from "@zulv/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, RefreshCw, RotateCcw } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { UsageChoices, UsageMultiFilter, type UsageOption } from "./UsageMultiFilter.tsx";
import { UsageSummary } from "./UsageSummary.tsx";
import { UsageTimeFilter } from "./UsageTimeFilter.tsx";
import type { Metric } from "./usageFormat.ts";
import type { UsageRange } from "./usageRange.ts";
import type { Selection } from "./usageSelection.ts";
import type { Dimension } from "./usageSeries.ts";
import styles from "./UsageSidebar.module.css";

interface Props {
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
  return (
    <aside className={styles.sidebar} aria-label={t("tokensPage.filters")}>
      <header className={styles.header}>
        <Button
          variant="ghost"
          className={styles.back}
          title={t("tokensPage.back")}
          onClick={() => void navigate({ to: "/" })}
        >
          <ArrowLeft size={14} />
          <span>{t("tokensPage.title")}</span>
        </Button>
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
        <UsageTimeFilter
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
              title={t(`tokensPage.filter.${id}`)}
              options={options[id]}
              selection={filters[id]}
              onChange={(next) => onSelect(id, next)}
            />
          ))}
          <Button
            size="sm"
            variant="ghost"
            className={styles.reset}
            disabled={!filtered}
            onClick={onReset}
          >
            <RotateCcw size={13} />
            {t("tokensPage.reset")}
          </Button>
        </div>
        <UsageSummary totals={totals} metric={metric} onMetric={onMetric} />
      </div>
    </aside>
  );
}
