import { describe, expect, it } from "vite-plus/test";
import { cacheHitRate, costText, formatPercent, formatTokens, formatUsd } from "./usageFormat.ts";
import {
  isSteppable,
  localDateKey,
  rangeBounds,
  rangeDates,
  stepRange,
  usageRange,
  type UsageRangeId,
} from "./usageRange.ts";
import { isSelected, only, selectionParam, toggleSelection } from "./usageSelection.ts";

describe("rangeBounds", () => {
  // 2026-12-17 16:30 东八区 = 08:30 UTC
  const now = Date.UTC(2026, 11, 17, 8, 30);
  const tz = 480;
  const midnight = Date.UTC(2026, 11, 16, 16, 0); // 东八区 12-17 00:00
  const bounds = (id: UsageRangeId, offset = 0) =>
    rangeBounds({ ...usageRange(id, now, tz), offset }, now, tz);

  it("starts on the client's local midnight", () => {
    expect(bounds("today")).toEqual({ from: midnight, to: now });
    expect(bounds("7d").from).toBe(midnight - 6 * 86_400_000);
    expect(bounds("30d").from).toBe(midnight - 29 * 86_400_000);
    expect(bounds("365d").from).toBe(midnight - 364 * 86_400_000);
    expect(bounds("365d", -1).to).toBe(bounds("365d").from - 1);
    expect(bounds("90d", -1).to).toBe(bounds("90d").from - 1);
  });
  it("starts the month and year on the local first day, and `all` from the epoch", () => {
    expect(bounds("month").from).toBe(Date.UTC(2026, 10, 30, 16, 0));
    expect(bounds("year").from).toBe(Date.UTC(2025, 11, 31, 16, 0));
    expect(bounds("all").from).toBe(0);
  });
  it("steps back by whole periods and ends them at their last moment", () => {
    expect(bounds("today", -1)).toEqual({ from: midnight - 86_400_000, to: midnight - 1 });
    expect(bounds("7d", -1)).toEqual({
      from: midnight - 13 * 86_400_000,
      to: midnight - 6 * 86_400_000 - 1,
    });
    expect(bounds("month", -1)).toEqual({
      from: Date.UTC(2026, 9, 31, 16, 0),
      to: Date.UTC(2026, 10, 30, 16, 0) - 1,
    });
    expect(bounds("year", -1).to).toBe(Date.UTC(2025, 11, 31, 16, 0) - 1);
  });
  it("covers whole local days for a custom range", () => {
    const custom = {
      ...usageRange("custom", now, tz),
      custom: { from: "2026-12-01", to: "2026-12-03" },
    };
    expect(rangeBounds(custom, now, tz)).toEqual({
      from: Date.UTC(2026, 10, 30, 16, 0),
      to: Date.UTC(2026, 11, 3, 16, 0) - 1,
    });
    expect(rangeDates(custom, now, tz)).toEqual({ from: "2026-12-01", to: "2026-12-03" });
  });
  it("only steps back from the current period forwards", () => {
    const today = usageRange("today", now, tz);
    expect(stepRange(today, 1).offset).toBe(0);
    expect(stepRange(stepRange(today, -1), -1).offset).toBe(-2);
    expect(isSteppable(usageRange("all", now, tz))).toBe(false);
  });
  it("respects zones west of UTC", () => {
    // 西八区 12-17 00:30 本地 = 08:30 UTC;本地午夜是 08:00 UTC
    expect(
      rangeBounds(
        usageRange("today", Date.UTC(2026, 11, 17, 8, 30), -480),
        Date.UTC(2026, 11, 17, 8, 30),
        -480,
      ).from,
    ).toBe(Date.UTC(2026, 11, 17, 8, 0));
  });
  it("formats a timestamp as the local calendar date", () => {
    expect(localDateKey(Date.UTC(2026, 11, 16, 17, 0), 480)).toBe("2026-12-17");
    expect(localDateKey(Date.UTC(2026, 11, 16, 14, 0), 480)).toBe("2026-12-16");
  });
});

describe("selection", () => {
  const all = ["a", "b", "c"];
  it("is everything by default and goes back to null once everything is selected again", () => {
    expect(isSelected(null, "a")).toBe(true);
    const withoutB = toggleSelection(null, all, "b");
    expect([...withoutB!].sort()).toEqual(["a", "c"]);
    expect(isSelected(withoutB, "b")).toBe(false);
    expect(toggleSelection(withoutB, all, "b")).toBeNull();
  });
  it("can narrow to one value and only sends a parameter when narrowed", () => {
    expect(selectionParam(null)).toBeUndefined();
    expect(selectionParam(only(all, "c"))).toEqual(["c"]);
    expect(only(["a"], "a")).toBeNull();
  });
});

describe("format", () => {
  it("distinguishes a small share from zero and unknown prices from free usage", () => {
    expect(formatPercent(1 / 3027, "en")).toBe("<1%");
    expect(formatPercent(0, "en")).toBe("0%");
    const row = { totalTokens: 100, unpricedTokens: 100, costUsd: 0, estimatedCostUsd: 0 };
    expect(costText(row, "en")).toBe("—");
    expect(costText({ ...row, unpricedTokens: 0 }, "en")).toBe("$0");
  });
  it("compacts token counts and money", () => {
    expect(formatTokens(999, "en")).toBe("999");
    expect(formatTokens(73_543, "en")).toBe("73.54K");
    expect(formatTokens(6_071_204_392, "en")).toBe("6.07B");
    expect(formatUsd(0, "en")).toBe("$0");
    expect(formatUsd(0.004, "en")).toBe("<$0.01");
    expect(formatUsd(12.345, "en")).toBe("$12.35");
  });
  it("computes the cache hit rate, null without input", () => {
    expect(cacheHitRate({ input: 100, cacheRead: 300, cacheWrite: 0 })).toBe(0.75);
    expect(cacheHitRate({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  });
});
