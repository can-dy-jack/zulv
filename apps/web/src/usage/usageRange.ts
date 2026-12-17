export const USAGE_RANGES = ["today", "7d", "30d", "month", "all"] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

const DAY_MS = 86_400_000;

/** 客户端本地时间减 UTC(东八区 480);服务端按它分日。 */
export const localOffsetMinutes = (now: Date = new Date()): number => -now.getTimezoneOffset();

const startOfLocalDay = (at: number, tz: number): number =>
  Math.floor((at + tz * 60_000) / DAY_MS) * DAY_MS - tz * 60_000;

/**
 * 时间范围换成毫秒区间(含两端)。"7 天""30 天"是含今天在内的 N 个日历日;`all` 从 0 开始
 * (服务端只补最多 400 天的空日子,图表不会被撑开)。
 */
export function rangeBounds(
  range: UsageRange,
  now: number,
  tzOffsetMinutes: number,
): { readonly from: number; readonly to: number } {
  const today = startOfLocalDay(now, tzOffsetMinutes);
  switch (range) {
    case "today":
      return { from: today, to: now };
    case "7d":
      return { from: today - 6 * DAY_MS, to: now };
    case "30d":
      return { from: today - 29 * DAY_MS, to: now };
    case "month": {
      const local = new Date(now + tzOffsetMinutes * 60_000);
      const first =
        Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - tzOffsetMinutes * 60_000;
      return { from: first, to: now };
    }
    case "all":
      return { from: 0, to: now };
  }
}
