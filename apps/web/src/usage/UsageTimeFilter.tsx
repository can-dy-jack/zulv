import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import {
  USAGE_RANGES,
  isSteppable,
  localDateKey,
  rangeDates,
  stepRange,
  usageRange,
  type UsageRange,
  type UsageRangeId,
} from "./usageRange.ts";
import styles from "./UsageTimeFilter.module.css";

interface Props {
  readonly patterns: boolean;
  readonly range: UsageRange;
  readonly onRange: (range: UsageRange) => void;
  /** 当前时刻和客户端时区(本地减 UTC 的分钟数):算范围覆盖的日期用。 */
  readonly now: number;
  readonly tzOffsetMinutes: number;
  /** 最早一条记录的时间(毫秒);`all` 范围用它写"统计起始于…"。 */
  readonly earliest: number | null;
}

/** 时间范围:预设(今天 / 近 7 天 / … / 今年 / 全部)、前后翻周期、自定义起止日期。 */
export function UsageTimeFilter({
  patterns,
  range,
  onRange,
  now,
  tzOffsetMinutes,
  earliest,
}: Props) {
  const { t } = useTranslation();
  const dates = rangeDates(range, now, tzOffsetMinutes);
  const steppable = isSteppable(range);
  const today = rangeDates(usageRange("today"), now, tzOffsetMinutes).to;
  // 切到自定义时从当前看的日期起步,不用重新选
  const pick = (id: UsageRangeId) => {
    const next = usageRange(id, now, tzOffsetMinutes);
    onRange(
      id === "custom" && dates.from !== null
        ? { ...next, custom: { from: dates.from, to: dates.to } }
        : { ...next, custom: range.custom },
    );
  };
  const setCustom = (edge: "from" | "to", value: string) => {
    if (value === "") return;
    const { from, to } = range.custom;
    onRange({
      ...range,
      custom:
        edge === "from"
          ? { from: value, to: to < value ? value : to }
          : { from: from > value ? value : from, to: value },
    });
  };
  return (
    <div className={styles.root}>
      <div className={styles.label}>
        <CalendarDays size={14} aria-hidden />
        {t("tokensPage.range.label")}
        <Button
          size="xs"
          variant={range.id === "custom" ? "outline" : "ghost"}
          aria-pressed={range.id === "custom"}
          onClick={() => pick("custom")}
        >
          {t("tokensPage.range.custom")}
        </Button>
      </div>
      <div className={styles.presets} role="group" aria-label={t("tokensPage.range.label")}>
        {USAGE_RANGES.filter(
          (id) => id !== "custom" && (patterns || (id !== "90d" && id !== "365d")),
        ).map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={range.id === id && range.offset === 0}
            onClick={() => pick(id)}
          >
            {t(`tokensPage.range.${id}`)}
          </button>
        ))}
      </div>
      {range.id === "all" && earliest !== null && (
        <p className={styles.since}>
          {t("tokensPage.range.since", { date: localDateKey(earliest, tzOffsetMinutes) })}
        </p>
      )}
      {steppable && (
        <div className={styles.stepper}>
          <Button
            icon
            size="sm"
            variant="ghost"
            aria-label={t("tokensPage.range.previous")}
            title={t("tokensPage.range.previous")}
            onClick={() => onRange(stepRange(range, -1))}
          >
            <ChevronLeft size={14} />
          </Button>
          <span className={styles.dates}>
            {dates.from === dates.to || dates.from === null
              ? dates.to
              : `${dates.from} – ${dates.to}`}
          </span>
          <Button
            icon
            size="sm"
            variant="ghost"
            aria-label={t("tokensPage.range.next")}
            title={t("tokensPage.range.next")}
            disabled={range.offset === 0}
            onClick={() => onRange(stepRange(range, 1))}
          >
            <ChevronRight size={14} />
          </Button>
        </div>
      )}
      {range.id === "custom" && (
        <div className={styles.custom}>
          <input
            type="date"
            aria-label={t("tokensPage.range.from")}
            value={range.custom.from}
            max={today}
            onChange={(event) => setCustom("from", event.target.value)}
          />
          <span aria-hidden>–</span>
          <input
            type="date"
            aria-label={t("tokensPage.range.to")}
            value={range.custom.to}
            max={today}
            onChange={(event) => setCustom("to", event.target.value)}
          />
        </div>
      )}
    </div>
  );
}
