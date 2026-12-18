import type { UsagePatternsResult } from "@zulv/contracts";
import { metricValue, type Metric } from "./usageFormat.ts";

const DAY = 86_400_000;
export const HOURS = Array.from({ length: 24 }, (_, i) => i);
export const WEEK = HOURS.slice(0, 7);

/** 用 UTC 做日历运算,避免跨夏令时把日期多算或少算一天。 */
export function calendarPage(from: string, to: string, year: number) {
  const paged = Date.parse(to) - Date.parse(from) >= 366 * DAY;
  const start = Date.parse(paged && from < `${year}-01-01` ? `${year}-01-01` : from);
  const end = Date.parse(paged && to > `${year}-12-31` ? `${year}-12-31` : to);
  const offset = (new Date(start).getUTCDay() + 6) % 7;
  const count = (end - start) / DAY + 1;
  const weeks = Math.ceil((offset + count) / 7);
  const dates = Array.from({ length: count }, (_, index) => {
    const date = new Date(start + index * DAY).toISOString().slice(0, 10);
    return { date, week: Math.floor((index + offset) / 7), weekday: (index + offset) % 7 };
  });
  const months = dates.filter(({ date, week }) => date.endsWith("-01") && week < weeks - 1);
  // 残月不足三列时把空间留给下个月,避免标签重叠或漏掉一月。
  if (dates[0] && (!months[0] || months[0].week >= 3)) months.unshift(dates[0]);
  return { paged, weeks, dates, months, compact: count <= 42 };
}

/** 非零用量分五档,平方根拉开小用量的差距。 */
export function heatLevel(value: number | null, max: number) {
  if (value === null) return "unpriced";
  return value > 0 && max > 0 ? Math.ceil(Math.sqrt(value / max) * 5) : 0;
}

export function weekdayMeans(week: UsagePatternsResult["week"], metric: Metric) {
  return week.flatMap(({ count, hours }, weekday) =>
    hours.map((totals, hour) => {
      const total = metricValue(totals, metric);
      return {
        hour,
        weekday,
        totals,
        count,
        value: !count || total === null ? null : total / count,
      };
    }),
  );
}
