import { describe, it, expect } from "vite-plus/test";
import { calendarPage, heatLevel, weekdayMeans } from "./patterns.ts";
import { emptyCellTotals } from "./usageSeries.ts";

describe("usage patterns", () => {
  it("lays out a leap year starting on Monday and clips the first and last pages", () => {
    const page = (year: number) => calendarPage("2023-12-31", "2025-01-02", year);
    expect(page(2023).dates).toEqual([{ date: "2023-12-31", week: 0, weekday: 6 }]);
    expect(page(2024).dates).toHaveLength(366);
    expect(page(2024).dates[59]).toEqual({ date: "2024-02-29", week: 8, weekday: 3 });
    expect(page(2025).dates).toHaveLength(2);
    expect(calendarPage("2023-12-31", "2024-12-29", 2024).paged).toBe(false);
    expect(calendarPage("2025-12-19", "2026-12-18", 2026).months[0]?.date).toBe("2026-01-01");
  });
  it("averages by weekday occurrence and distinguishes free, missing, and unpriced data", () => {
    const hour = { ...emptyCellTotals(), totalTokens: 100, turns: 1 };
    const week = [
      { count: 5, hours: [{ ...hour, costUsd: 10 }, hour, { ...hour, unpricedTokens: 100 }] },
      { count: 0, hours: [{ ...emptyCellTotals(), turns: 0 }] },
    ];
    expect(weekdayMeans(week, "cost").map((cell) => cell.value)).toEqual([2, 0, null, null]);
    expect(weekdayMeans(week, "tokens").map((cell) => cell.value)).toEqual([20, 20, 20, null]);
    expect(heatLevel(null, 0)).toBe("unpriced");
    expect(heatLevel(0, 0)).toBe(0);
  });
});
