import { createStore, type Store } from "@zulv/client-runtime/store";

/** `system` = 跟随系统(浏览器本地时区);否则是 IANA 时区名,如 `Asia/Shanghai`、`UTC`。 */
export type TimeZonePreference = "system" | (string & {});
/** `auto` = 按界面语言的习惯;`h12` = 12 小时制;`h23` = 24 小时制。 */
export type HourCyclePreference = "auto" | "h12" | "h23";

/**
 * 日期的写法。`auto` = 界面语言自己的习惯;`long` = 语言自己的完整写法(2026年6月15日 / June 15, 2026);
 * 其余是固定的数字写法:`iso` 2026-06-15、`ymd` 2026/06/15、`mdy` 06/15/2026、`dmy` 15/06/2026。
 */
export type DateStylePreference = "auto" | "long" | "iso" | "ymd" | "mdy" | "dmy";
export const DATE_STYLES: readonly DateStylePreference[] = [
  "auto",
  "long",
  "iso",
  "ymd",
  "mdy",
  "dmy",
];

export interface DateTimePreferences {
  readonly timeZone: TimeZonePreference;
  readonly hourCycle: HourCyclePreference;
  readonly dateStyle: DateStylePreference;
}

export const DATE_TIME_KEY = "zulv.datetime";

export const DEFAULT_DATE_TIME_PREFERENCES: DateTimePreferences = {
  timeZone: "system",
  hourCycle: "auto",
  dateStyle: "auto",
};

export interface DateTimeController {
  readonly store: Store<DateTimePreferences>;
  /** `"system"` 或 IANA 时区名;不认识的值忽略(来自 UI 的 Select 是 string)。 */
  setTimeZone(timeZone: string): void;
  /** `"auto"`、`"h12"`、`"h23"`;其他值忽略。 */
  setHourCycle(hourCycle: string): void;
  /** `DATE_STYLES` 里的一个;其他值忽略。 */
  setDateStyle(dateStyle: string): void;
}

export function isHourCycle(value: unknown): value is HourCyclePreference {
  return value === "auto" || value === "h12" || value === "h23";
}

export function isDateStyle(value: unknown): value is DateStylePreference {
  return DATE_STYLES.includes(value as DateStylePreference);
}

export function isTimeZone(value: unknown): value is TimeZonePreference {
  if (typeof value !== "string" || value === "") return false;
  if (value === "system") return true;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function read(storage: Pick<Storage, "getItem">): DateTimePreferences {
  try {
    const raw = storage.getItem(DATE_TIME_KEY);
    const value: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULT_DATE_TIME_PREFERENCES;
    const { timeZone, hourCycle, dateStyle } = value as Record<string, unknown>;
    // 两个字段各自校验:一个坏了不影响另一个
    return {
      timeZone: isTimeZone(timeZone) ? timeZone : DEFAULT_DATE_TIME_PREFERENCES.timeZone,
      hourCycle: isHourCycle(hourCycle) ? hourCycle : DEFAULT_DATE_TIME_PREFERENCES.hourCycle,
      dateStyle: isDateStyle(dateStyle) ? dateStyle : DEFAULT_DATE_TIME_PREFERENCES.dateStyle,
    };
  } catch {
    return DEFAULT_DATE_TIME_PREFERENCES;
  }
}

export function createDateTimeController(
  storage: Pick<Storage, "getItem" | "setItem">,
): DateTimeController {
  const store = createStore<DateTimePreferences>(read(storage));

  function update(next: DateTimePreferences): void {
    try {
      storage.setItem(DATE_TIME_KEY, JSON.stringify(next));
    } catch {
      // 存储不可用时只是不记住选择,不影响使用
    }
    store.setState(next);
  }

  return {
    store,
    setTimeZone(timeZone) {
      if (isTimeZone(timeZone)) update({ ...store.getState(), timeZone });
    },
    setHourCycle(hourCycle) {
      if (isHourCycle(hourCycle)) update({ ...store.getState(), hourCycle });
    },
    setDateStyle(dateStyle) {
      if (isDateStyle(dateStyle)) update({ ...store.getState(), dateStyle });
    },
  };
}
