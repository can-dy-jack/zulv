import { i18n } from "./index.ts";

type DateInput = string | number | Date;

/** 日期时间统一走这里,按当前界面语言格式化。 */
export const formatDateTime = (value: DateInput): string =>
  new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(value),
  );

export const formatTime = (value: DateInput): string =>
  new Intl.DateTimeFormat(i18n.language, { timeStyle: "short" }).format(new Date(value));

const RELATIVE_UNITS = [
  ["week", 7 * 24 * 3600_000],
  ["day", 24 * 3600_000],
  ["hour", 3600_000],
  ["minute", 60_000],
] as const;

/** 紧凑的相对时间("现在"、"5分钟"、"3h"),一个月以上退回日期。侧栏这种窄位置用,不带"前"字。 */
export const formatRelativeTime = (value: DateInput, now: number = Date.now()): string => {
  const date = new Date(value);
  const elapsed = Math.max(0, now - date.getTime());
  if (elapsed < 60_000)
    return new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" }).format(0, "second");
  if (elapsed >= 30 * 24 * 3600_000)
    return new Intl.DateTimeFormat(i18n.language, { dateStyle: "short" }).format(date);
  const [unit, size] = RELATIVE_UNITS.find(([, size]) => elapsed >= size)!;
  return new Intl.NumberFormat(i18n.language, {
    style: "unit",
    unit,
    unitDisplay: "narrow",
  }).format(Math.floor(elapsed / size));
};
