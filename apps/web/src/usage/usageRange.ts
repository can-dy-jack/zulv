/** 预设的时间范围;`custom` 用 `UsageRange.custom` 里的起止日期。 */
export const USAGE_RANGES = [
  "today",
  "7d",
  "30d",
  "90d",
  "365d",
  "month",
  "year",
  "all",
  "custom",
] as const;
export type UsageRangeId = (typeof USAGE_RANGES)[number];

export interface UsageRange {
  readonly id: UsageRangeId;
  /**
   * 向过去平移了几个周期(0 = 当前):今天 → 昨天,7 天 → 再往前 7 天,本月 → 上个月,今年 → 去年。
   * `all` 和 `custom` 不平移。
   */
  readonly offset: number;
  /** 自定义范围的起止日期(含两端),本地日历日 `YYYY-MM-DD`。 */
  readonly custom: { readonly from: string; readonly to: string };
}

const DAY_MS = 86_400_000;

/** 客户端本地时间减 UTC(东八区 480);服务端按它分日。 */
export const localOffsetMinutes = (now: Date = new Date()): number => -now.getTimezoneOffset();

const dateKey = (at: number, tz: number): string =>
  new Date(at + tz * 60_000).toISOString().slice(0, 10);

/** 某一时刻在客户端时区里的本地日历日 `YYYY-MM-DD`。 */
export const localDateKey = dateKey;

const startOfLocalDay = (at: number, tz: number): number =>
  Math.floor((at + tz * 60_000) / DAY_MS) * DAY_MS - tz * 60_000;

/** 本地日历日 `YYYY-MM-DD` 的 0 点。 */
const startOfDateKey = (key: string, tz: number): number =>
  Date.parse(`${key}T00:00:00Z`) - tz * 60_000;

export function usageRange(
  id: UsageRangeId,
  now: number = Date.now(),
  tz: number = localOffsetMinutes(),
): UsageRange {
  const today = dateKey(now, tz);
  return { id, offset: 0, custom: { from: dateKey(now - 6 * DAY_MS, tz), to: today } };
}

export const isDefaultRange = (range: UsageRange, defaultId: UsageRangeId): boolean =>
  range.id === defaultId && range.offset === 0;

/** 能不能前后翻:`all` 和 `custom` 是固定的。 */
export const isSteppable = (range: UsageRange): boolean =>
  range.id !== "all" && range.id !== "custom";

export const stepRange = (range: UsageRange, direction: -1 | 1): UsageRange => ({
  ...range,
  offset: Math.min(0, range.offset + direction),
});

/**
 * 时间范围换成毫秒区间(含两端)。"7 天""30 天"是含今天在内的 N 个日历日;当前周期的终点是现在,
 * 往前翻的周期取到当天(月、年)的最后一刻;`all` 从 0 开始(服务端按第一条记录起算)。
 */
export function rangeBounds(
  range: UsageRange,
  now: number,
  tzOffsetMinutes: number,
): { readonly from: number; readonly to: number } {
  const tz = tzOffsetMinutes;
  const today = startOfLocalDay(now, tz);
  const upTo = (end: number) => Math.min(now, end - 1);
  const { offset } = range;
  switch (range.id) {
    case "today": {
      const from = today + offset * DAY_MS;
      return { from, to: upTo(from + DAY_MS) };
    }
    case "7d":
    case "30d":
    case "90d":
    case "365d": {
      const days = parseInt(range.id, 10);
      const last = today + offset * days * DAY_MS;
      return { from: last - (days - 1) * DAY_MS, to: upTo(last + DAY_MS) };
    }
    case "month": {
      const local = new Date(now + tz * 60_000);
      const month = (index: number) =>
        Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + index, 1) - tz * 60_000;
      return { from: month(offset), to: upTo(month(offset + 1)) };
    }
    case "year": {
      const local = new Date(now + tz * 60_000);
      const year = (index: number) => Date.UTC(local.getUTCFullYear() + index, 0, 1) - tz * 60_000;
      return { from: year(offset), to: upTo(year(offset + 1)) };
    }
    case "all":
      return { from: 0, to: now };
    case "custom": {
      const { from, to } = range.custom;
      const start = startOfDateKey(from, tz);
      return { from: start, to: Math.max(start, startOfDateKey(to, tz) + DAY_MS - 1) };
    }
  }
}

/** 范围覆盖的日历日(含两端),界面用来写"2026-12-01 – 2026-12-18";`all` 没有起点。 */
export function rangeDates(
  range: UsageRange,
  now: number,
  tzOffsetMinutes: number,
): { readonly from: string | null; readonly to: string } {
  const bounds = rangeBounds(range, now, tzOffsetMinutes);
  return {
    from: range.id === "all" ? null : dateKey(bounds.from, tzOffsetMinutes),
    to: dateKey(bounds.to, tzOffsetMinutes),
  };
}
