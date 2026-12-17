import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, CalendarDays, RefreshCw, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
import { UsageChoices, UsageMultiFilter, type UsageOption } from "./UsageMultiFilter.tsx";
import { USAGE_RANGES, type UsageRange } from "./usageRange.ts";
import type { Selection } from "./usageSelection.ts";
import styles from "./UsageSidebar.module.css";

export type Dimension = "agent" | "model" | "project";

interface Props {
  readonly range: UsageRange;
  readonly onRange: (range: UsageRange) => void;
  readonly options: Record<Dimension, ReadonlyArray<UsageOption>>;
  readonly filters: Record<Dimension, Selection>;
  readonly onSelect: (id: Dimension, selection: Selection) => void;
  readonly filtered: boolean;
  readonly onReset: () => void;
  readonly loading: boolean;
  readonly onRefresh: () => void;
}

export function UsageSidebar({
  range,
  onRange,
  options,
  filters,
  onSelect,
  filtered,
  onReset,
  loading,
  onRefresh,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const controls = useId();
  return (
    <aside
      className={styles.sidebar}
      data-density="compact"
      data-expanded={expanded}
      aria-label={t("tokensPage.filters")}
    >
      <header className={styles.header}>
        <Button
          variant="ghost"
          icon
          aria-label={t("tokensPage.back")}
          title={t("tokensPage.back")}
          onClick={() => void navigate({ to: "/" })}
        >
          <ArrowLeft size={17} />
        </Button>
        <h1>{t("tokensPage.title")}</h1>
        <div className={styles.mobile}>
          <Button
            variant={filtered ? "outline" : "ghost"}
            size="sm"
            aria-expanded={expanded}
            aria-controls={controls}
            aria-label={t("tokensPage.filters")}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <X size={14} /> : <SlidersHorizontal size={14} />}
            {expanded ? t("common.close") : t("tokensPage.filters")}
          </Button>
        </div>
        <Button
          variant="ghost"
          icon
          aria-label={t("tokensPage.refresh")}
          title={t("tokensPage.refresh")}
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw size={14} />
        </Button>
      </header>
      <div className={styles.controls} id={controls}>
        <div className={styles.range}>
          <span>
            <CalendarDays size={14} />
            {t("tokensPage.range.label")}
          </span>
          <Select
            value={range}
            label={t("tokensPage.range.label")}
            options={USAGE_RANGES.map((id) => ({ value: id, label: t(`tokensPage.range.${id}`) }))}
            onChange={(next) => onRange(next as UsageRange)}
          />
        </div>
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
          <Button size="sm" variant="ghost" disabled={!filtered} onClick={onReset}>
            <RotateCcw size={13} />
            {t("tokensPage.reset")}
          </Button>
        </div>
      </div>
    </aside>
  );
}
