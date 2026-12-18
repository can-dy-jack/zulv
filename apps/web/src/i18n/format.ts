import { useMemo } from "react";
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

/** 固定的数字日期写法(`DateStylePreference` 里除 auto/long 以外的)。数字一律用拉丁数字。 */
function numericDate(
  style: Exclude<DateStylePreference, "auto" | "long">,
  zone: Intl.DateTimeFormatOptions,
  date: Date,
): string {
  const parts = dateFormat("en", {
    ...zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const [y, m, d] = [part("year"), part("month"), part("day")];
  switch (style) {
    case "iso":
      return `${y}-${m}-${d}`;
    case "ymd":
      return `${y}/${m}/${d}`;
    case "mdy":
      return `${m}/${d}/${y}`;
    case "dmy":
      return `${d}/${m}/${y}`;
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
  const formatDate = (value: DateInput): string =>
    dateStyle === "iso" || dateStyle === "ymd" || dateStyle === "mdy" || dateStyle === "dmy"
      ? numericDate(dateStyle, zone, new Date(value))
      : dateFormat(locale, {
          ...zone,
          dateStyle: dateStyle === "long" ? "long" : "medium",
        }).format(new Date(value));

  return {
    formatDate,
    formatTime,
    formatDateTime: (value) =>
      `${formatDate(value)}${dateTimeSeparator(locale)}${formatTime(value)}`,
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
