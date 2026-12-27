import { useEffect, useMemo, useState } from "react";
import type { DateStylePreference, DateTimePreferences } from "./dateTimeController.ts";
import { useDateTimePreferences, useLocale } from "./index.ts";

type DateInput = string | number | Date;

export interface DateTimeFormatters {
  /** 日期 + 时间,如 `2026年6月15日 15:04`。 */
  readonly formatDateTime: (value: DateInput) => string;
  /** 只有日期,如 `2026年6月15日`。 */
  readonly formatDate: (value: DateInput) => string;
  /** 只有时间,如 `15:04`。 */
  readonly formatTime: (value: DateInput) => string;
  /**
   * 消息这类时间点:今天只写时间(`15:04`),昨天 `昨天 15:04`,今年内 `6月10日 15:04`(不写年),
   * 更早的同 `formatDateTime`。"今天"按所选时区的日历日算,比 `now` 还晚的也当今天。
   */
  readonly formatTimestamp: (value: DateInput, now?: number) => string;
  /** 紧凑的相对时间("现在"、"5分钟"、"3h"),一个月以上退回日期。侧栏这种窄位置用,不带"前"字。 */
  readonly formatRelativeTime: (value: DateInput, now?: number) => string;
}

const RELATIVE_UNITS = [
  ["week", 7 * 24 * 3600_000],
  ["day", 24 * 3600_000],
  ["hour", 3600_000],
  ["minute", 60_000],
] as const;

const formatCache = new Map<string, Intl.DateTimeFormat>();

function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = formatCache.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, options);
    formatCache.set(key, format);
  }
  return format;
}

const separatorCache = new Map<string, string>();
const REFERENCE = new Date(Date.UTC(2026, 0, 2, 15, 4));

/**
 * 这个语言把日期和时间拼在一起时用的连接符(en 是 ", ",中文是空格)。
 * 日期和时间分开格式化再拼:同时给 dateStyle 和 hourCycle 时,个别语言(如 zh-CN 的 12 小时制)
 * 会连日期的写法一起改掉。
 */
function dateTimeSeparator(locale: string): string {
  const cached = separatorCache.get(locale);
  if (cached !== undefined) return cached;
  const base = { timeZone: "UTC" } as const;
  const full = dateFormat(locale, { ...base, dateStyle: "medium", timeStyle: "short" }).format(
    REFERENCE,
  );
  const date = dateFormat(locale, { ...base, dateStyle: "medium" }).format(REFERENCE);
  const time = dateFormat(locale, { ...base, timeStyle: "short" }).format(REFERENCE);
  const fits =
    full.startsWith(date) && full.endsWith(time) && full.length >= date.length + time.length;
  const separator = fits ? full.slice(date.length, full.length - time.length) : " ";
  separatorCache.set(locale, separator);
  return separator;
}

/** 固定的数字日期写法(`DateStylePreference` 里除 auto/long 以外的)。 */
type NumericDateStyle = Exclude<DateStylePreference, "auto" | "long">;

const isNumericStyle = (style: DateStylePreference): style is NumericDateStyle =>
  style !== "auto" && style !== "long";

const yesterdayCache = new Map<string, string>();

/** 这个语言的"昨天"(`Intl.RelativeTimeFormat` 的说法);放在开头,所以首字母大写(en 是 "Yesterday")。 */
function yesterdayWord(locale: string): string {
  let word = yesterdayCache.get(locale);
  if (word === undefined) {
    const raw = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day");
    word = raw.charAt(0).toLocaleUpperCase(locale) + raw.slice(1);
    yesterdayCache.set(locale, word);
  }
  return word;
}

interface CalendarDay {
  readonly year: string;
  readonly month: string;
  readonly day: string;
}

/** 这一刻在所选时区里是哪一天(补零的拉丁数字)。 */
function calendarDay(zone: Intl.DateTimeFormatOptions, date: Date): CalendarDay {
  const parts = dateFormat("en", {
    ...zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { year: part("year"), month: part("month"), day: part("day") };
}

/** 日历日的序号(1970-01-01 是 0),两天相减就是差几天,不受夏令时影响。 */
const dayNumber = ({ year, month, day }: CalendarDay): number =>
  Date.UTC(Number(year), Number(month) - 1, Number(day)) / 86_400_000;

/**
 * 固定的数字日期写法,数字一律用拉丁数字。`withYear: false` 是不写年的月日(`06-05`、`05/06`)。
 */
function numericDate(
  style: NumericDateStyle,
  { year: y, month: m, day: d }: CalendarDay,
  withYear = true,
): string {
  switch (style) {
    case "iso":
      return withYear ? `${y}-${m}-${d}` : `${m}-${d}`;
    case "ymd":
      return withYear ? `${y}/${m}/${d}` : `${m}/${d}`;
    case "mdy":
      return withYear ? `${m}/${d}/${y}` : `${m}/${d}`;
    case "dmy":
      return withYear ? `${d}/${m}/${y}` : `${d}/${m}`;
  }
}

/** 纯函数:按语言和时区/小时制/日期样式偏好造出格式化函数(没有偏好 = 与界面语言的默认习惯一致)。 */
export function createDateTimeFormatters(
  locale: string,
  preferences: DateTimePreferences,
): DateTimeFormatters {
  const zone: Intl.DateTimeFormatOptions =
    preferences.timeZone === "system" ? {} : { timeZone: preferences.timeZone };
  // 12 小时制用字段而不是 timeStyle:timeStyle 配 hourCycle 会把 zh-CN 写成"下午03:04"(小时补零),
  // 字段写法是"下午3:04"。24 小时制和默认仍用 timeStyle(zh-CN 的 "09:07" 才是它自己的写法)。
  const timeOptions: Intl.DateTimeFormatOptions =
    preferences.hourCycle === "h12"
      ? { hour: "numeric", minute: "2-digit", hourCycle: "h12" }
      : preferences.hourCycle === "h23"
        ? { timeStyle: "short", hourCycle: "h23" }
        : { timeStyle: "short" };

  const formatTime = (value: DateInput): string =>
    dateFormat(locale, { ...zone, ...timeOptions }).format(new Date(value));
  const { dateStyle } = preferences;
  const formatDate = (value: DateInput): string => {
    const date = new Date(value);
    return isNumericStyle(dateStyle)
      ? numericDate(dateStyle, calendarDay(zone, date))
      : dateFormat(locale, {
          ...zone,
          dateStyle: dateStyle === "long" ? "long" : "medium",
        }).format(date);
  };
  // 不写年的月日,跟着日期样式:`6月10日`、`Jun 10`、`June 10`(long)、`06-10`(iso)
  const formatMonthDay = (date: Date): string =>
    isNumericStyle(dateStyle)
      ? numericDate(dateStyle, calendarDay(zone, date), false)
      : dateFormat(locale, {
          ...zone,
          month: dateStyle === "long" ? "long" : "short",
          day: "numeric",
        }).format(date);

  return {
    formatDate,
    formatTime,
    formatDateTime: (value) =>
      `${formatDate(value)}${dateTimeSeparator(locale)}${formatTime(value)}`,
    formatTimestamp(value, now = Date.now()) {
      const date = new Date(value);
      const time = formatTime(date);
      const day = calendarDay(zone, date);
      const today = calendarDay(zone, new Date(now));
      const daysAgo = dayNumber(today) - dayNumber(day);
      if (daysAgo <= 0) return time;
      const separator = dateTimeSeparator(locale);
      if (daysAgo === 1) return `${yesterdayWord(locale)}${separator}${time}`;
      const dayText = day.year === today.year ? formatMonthDay(date) : formatDate(date);
      return `${dayText}${separator}${time}`;
    },
    formatRelativeTime(value, now = Date.now()) {
      const date = new Date(value);
      const elapsed = Math.max(0, now - date.getTime());
      if (elapsed < 60_000)
        return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "second");
      if (elapsed >= 30 * 24 * 3600_000)
        return dateStyle === "auto" || dateStyle === "long"
          ? dateFormat(locale, { ...zone, dateStyle: "short" }).format(date)
          : formatDate(date);
      const [unit, size] = RELATIVE_UNITS.find(([, size]) => elapsed >= size)!;
      return new Intl.NumberFormat(locale, {
        style: "unit",
        unit,
        unitDisplay: "narrow",
      }).format(Math.floor(elapsed / size));
    },
  };
}

/** 组件里格式化日期时间的入口:界面语言、时区、时间制或日期样式变了会重新渲染。 */
export function useDateTimeFormat(): DateTimeFormatters {
  const preferences = useDateTimePreferences();
  const { locale } = useLocale();
  return useMemo(() => createDateTimeFormatters(locale, preferences), [locale, preferences]);
}

/**
 * 现在的时间,只在所选时区的日期变了(过了零点、换了时区)时才更新,给 `formatTimestamp` 当 `now`:
 * 页面一直开着,今天的消息过了零点也会从 `15:04` 变成"昨天 15:04";平时不触发重渲染。
 * 一个页面在上层调一次往下传,别在每条消息里各起一个定时器。
 */
export function useToday(): number {
  const { formatDate } = useDateTimeFormat();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const check = () => {
      const next = Date.now();
      setNow((current) => (formatDate(current) === formatDate(next) ? current : next));
    };
    check();
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, [formatDate]);
  return now;
}

/** 服务端已按客户端时区分好日历日和小时,格式化时不再偏移。星期从周一算起。 */
export function useCalendarFormat() {
  const { locale } = useLocale();
  const { hourCycle, dateStyle } = useDateTimePreferences();
  return useMemo(() => {
    const format = createDateTimeFormatters(locale, { timeZone: "UTC", hourCycle, dateStyle });
    const weekday = dateFormat(locale, { timeZone: "UTC", weekday: "short" });
    const month = dateFormat(locale, { timeZone: "UTC", month: "short" });
    const hour = dateFormat(locale, {
      timeZone: "UTC",
      hour: "numeric",
      ...(hourCycle === "auto" ? {} : { hourCycle }),
    });
    return {
      date: (key: string) => format.formatDate(key),
      month: (key: string) => month.format(Date.parse(key)),
      weekday: (index: number) => weekday.format(Date.UTC(2024, 0, 1 + index)),
      hour: (index: number) => hour.format(Date.UTC(2024, 0, 1, index)),
      slot: (index: number) =>
        `${format.formatTime(Date.UTC(2024, 0, 1, index))} – ${format.formatTime(Date.UTC(2024, 0, 1, index + 1))}`,
    };
  }, [locale, hourCycle, dateStyle]);
}
