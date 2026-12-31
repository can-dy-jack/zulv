import type { StorageCategory } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { cleanableBytes, formatSize, storageSegments } from "./storageView.ts";

const CATEGORIES: ReadonlyArray<StorageCategory> = [
  { id: "tools", bytes: 300, details: [], cleanup: { action: "tools", bytes: 100 } },
  { id: "database", bytes: 100, details: [], cleanup: { action: "database", bytes: 20 } },
  { id: "other", bytes: null, details: [] },
];

describe("storageView", () => {
  it("formats sizes up to GB", () => {
    expect(formatSize(250 * 1024 * 1024)).toBe("250 MB");
    expect(formatSize(3.8 * 1024 * 1024 * 1024)).toBe("3.8 GB");
  });

  it("splits the bar in proportion and skips unknown sizes", () => {
    expect(storageSegments(CATEGORIES, 400).map((segment) => segment.percent)).toEqual([75, 25, 0]);
    expect(storageSegments(CATEGORIES, 0).every((segment) => segment.percent === 0)).toBe(true);
  });

  it("adds up what can be cleaned", () => {
    expect(cleanableBytes(CATEGORIES)).toBe(120);
  });
});
