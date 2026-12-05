import { describe, expect, it } from "vite-plus/test";
import { formatRelativeTime } from "./format.ts";

const now = Date.parse("2026-06-15T12:00:00.000Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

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
});
