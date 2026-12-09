import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_DATE_TIME_PREFERENCES, type DateStylePreference } from "./dateTimeController.ts";
import { createDateTimeFormatters } from "./format.ts";

const now = Date.parse("2026-06-15T12:00:00.000Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

const { formatRelativeTime } = createDateTimeFormatters("en", DEFAULT_DATE_TIME_PREFERENCES);

describe("formatRelativeTime", () => {
  it("picks the largest unit that fits", () => {
    expect(formatRelativeTime(ago(5 * 60_000), now)).toMatch(/^5\D*$/);
    expect(formatRelativeTime(ago(3 * 3600_000), now)).toMatch(/^3\D*$/);
    expect(formatRelativeTime(ago(2 * 24 * 3600_000), now)).toMatch(/^2\D*$/);
    expect(formatRelativeTime(ago(15 * 24 * 3600_000), now)).toMatch(/^2\D*$/);
  });

  it("treats under a minute and future timestamps as now", () => {
    const justNow = formatRelativeTime(ago(10_000), now);
    expect(justNow).not.toMatch(/\d/);
    expect(formatRelativeTime(ago(-5_000), now)).toBe(justNow);
  });

  it("falls back to a date after a month", () => {
    expect(formatRelativeTime(ago(60 * 24 * 3600_000), now)).toMatch(/\d/);
  });

  it("shows the fallback date in the chosen time zone", () => {
    const at = "2026-01-01T23:30:00.000Z";
    const far = Date.parse("2026-06-15T00:00:00.000Z");
    const tokyo = createDateTimeFormatters("en", {
      ...DEFAULT_DATE_TIME_PREFERENCES,
      timeZone: "Asia/Tokyo",
    }).formatRelativeTime(at, far);
    const utc = createDateTimeFormatters("en", {
      ...DEFAULT_DATE_TIME_PREFERENCES,
      timeZone: "UTC",
    }).formatRelativeTime(at, far);
    expect(tokyo).toContain("2");
    expect(utc).toContain("1");
    expect(tokyo).not.toBe(utc);
  });
});

describe("time zone", () => {
  const at = "2026-06-15T00:05:00.000Z";
  const prefs = (timeZone: string) => ({ ...DEFAULT_DATE_TIME_PREFERENCES, timeZone });

  it("formats in the chosen zone", () => {
    expect(createDateTimeFormatters("zh-CN", prefs("UTC")).formatTime(at)).toBe("00:05");
    expect(createDateTimeFormatters("zh-CN", prefs("Asia/Shanghai")).formatTime(at)).toBe("08:05");
    expect(createDateTimeFormatters("zh-CN", prefs("America/New_York")).formatTime(at)).toBe(
      "20:05",
    );
  });

  it("moves the date along with the time", () => {
    expect(createDateTimeFormatters("zh-CN", prefs("UTC")).formatDateTime(at)).toBe(
      "2026年6月15日 00:05",
    );
    expect(createDateTimeFormatters("zh-CN", prefs("America/New_York")).formatDateTime(at)).toBe(
      "2026年6月14日 20:05",
    );
  });

  it("uses the local zone for system", () => {
    const local = new Intl.DateTimeFormat("zh-CN", { timeStyle: "short" }).format(new Date(at));
    expect(createDateTimeFormatters("zh-CN", prefs("system")).formatTime(at)).toBe(local);
  });
});

describe("hour cycle", () => {
  const at = "2026-06-15T15:04:00.000Z";
  const prefs = (hourCycle: "auto" | "h12" | "h23") => ({
    ...DEFAULT_DATE_TIME_PREFERENCES,
    timeZone: "UTC",
    hourCycle,
  });

  it("auto keeps each language's own convention", () => {
    expect(createDateTimeFormatters("en", prefs("auto")).formatTime(at)).toMatch(/^3:04\sPM$/);
    expect(createDateTimeFormatters("zh-CN", prefs("auto")).formatTime(at)).toBe("15:04");
  });

  it("overrides the language default both ways", () => {
    expect(createDateTimeFormatters("en", prefs("h23")).formatTime(at)).toBe("15:04");
    expect(createDateTimeFormatters("zh-CN", prefs("h12")).formatTime(at)).toBe("下午3:04");
    expect(createDateTimeFormatters("en", prefs("h12")).formatTime(at)).toMatch(/^3:04\sPM$/);
  });

  it("shows midnight as 00:05 rather than 24:05 in 24-hour mode", () => {
    expect(createDateTimeFormatters("en", prefs("h23")).formatTime("2026-06-15T00:05:00Z")).toBe(
      "00:05",
    );
  });

  it("keeps the language's date style when the hour cycle is overridden", () => {
    expect(createDateTimeFormatters("zh-CN", prefs("h12")).formatDateTime(at)).toBe(
      "2026年6月15日 下午3:04",
    );
    expect(createDateTimeFormatters("en", prefs("h23")).formatDateTime(at)).toBe(
      "Jun 15, 2026, 15:04",
    );
  });

  it("joins date and time exactly like the language's own combined format", () => {
    for (const locale of ["en", "zh-CN", "zh-TW"]) {
      const expected = new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(new Date(at));
      expect(createDateTimeFormatters(locale, prefs("auto")).formatDateTime(at)).toBe(expected);
    }
  });
});

describe("date style", () => {
  const at = "2026-06-05T15:04:00.000Z";
  const prefs = (dateStyle: DateStylePreference) => ({
    ...DEFAULT_DATE_TIME_PREFERENCES,
    timeZone: "UTC",
    dateStyle,
  });
  const date = (locale: string, dateStyle: DateStylePreference) =>
    createDateTimeFormatters(locale, prefs(dateStyle)).formatDate(at);

  it("writes the fixed numeric styles the same way in every language", () => {
    for (const locale of ["en", "zh-CN", "zh-TW"]) {
      expect(date(locale, "iso")).toBe("2026-06-05");
      expect(date(locale, "ymd")).toBe("2026/06/05");
      expect(date(locale, "mdy")).toBe("06/05/2026");
      expect(date(locale, "dmy")).toBe("05/06/2026");
    }
  });

  it("auto and long follow the language", () => {
    expect(date("en", "auto")).toBe("Jun 5, 2026");
    expect(date("zh-CN", "auto")).toBe("2026年6月5日");
    expect(date("en", "long")).toBe("June 5, 2026");
    expect(date("zh-CN", "long")).toBe("2026年6月5日");
  });

  it("uses the chosen style in the date-time string and the relative fallback", () => {
    const formatters = createDateTimeFormatters("en", prefs("iso"));
    expect(formatters.formatDateTime(at)).toMatch(/^2026-06-05, 3:04\sPM$/);
    const far = Date.parse("2026-09-01T00:00:00.000Z");
    expect(formatters.formatRelativeTime(at, far)).toBe("2026-06-05");
  });

  it("applies the time zone before writing the date", () => {
    const tokyo = createDateTimeFormatters("en", {
      ...prefs("iso"),
      timeZone: "Asia/Tokyo",
    }).formatDate("2026-06-05T20:00:00.000Z");
    expect(tokyo).toBe("2026-06-06");
  });
});
