import { describe, expect, it } from "vite-plus/test";
import {
  clamp01,
  indexToProgress,
  magneticProgress,
  pointerToArcProgress,
  pointerToHorizontalProgress,
  pointerToVerticalProgress,
  progressToIndex,
  stepIndexByKey,
} from "./dragMath.ts";

describe("dragMath", () => {
  it("clamps finite numbers and guards NaN/Infinity", () => {
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(0.42)).toBe(0.42);
    expect(clamp01(1.8)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("maps indices and normalized progress cleanly", () => {
    expect(indexToProgress(0, 5)).toBe(0);
    expect(indexToProgress(2, 5)).toBe(0.5);
    expect(indexToProgress(4, 5)).toBe(1);
    expect(indexToProgress(0, 1)).toBe(0);

    expect(progressToIndex(0, 5)).toBe(0);
    expect(progressToIndex(0.24, 5)).toBe(1);
    expect(progressToIndex(0.5, 5)).toBe(2);
    expect(progressToIndex(0.95, 5)).toBe(4);
    expect(progressToIndex(0.8, 1)).toBe(0);
  });

  it("magneticProgress stays monotonic, fixes detents, and pulls near notches", () => {
    // 精确落在档位和中点上
    expect(magneticProgress(0, 5)).toBe(0);
    expect(magneticProgress(0.25, 5)).toBeCloseTo(0.25, 6);
    expect(magneticProgress(0.375, 5)).toBeCloseTo(0.375, 6);
    expect(magneticProgress(1, 5)).toBe(1);

    // 紧挨档位右侧时比线性值更靠近档位(产生落槽感)
    const nearDetent = magneticProgress(0.29, 5, 0.45);
    expect(nearDetent).toBeGreaterThan(0.25);
    expect(nearDetent).toBeLessThan(0.29);

    // 全程严格单调递增
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const value = magneticProgress(i / 100, 5);
      expect(value).toBeGreaterThanOrEqual(prev);
      prev = value;
    }
  });

  it("projects horizontal and vertical pointers with inset padding", () => {
    const rect = { left: 100, top: 50, width: 220, height: 220 };
    expect(pointerToHorizontalProgress(110, rect, 10)).toBe(0);
    expect(pointerToHorizontalProgress(210, rect, 10)).toBe(0.5);
    expect(pointerToHorizontalProgress(310, rect, 10)).toBe(1);
    expect(pointerToHorizontalProgress(50, rect, 10)).toBe(0);

    // invert = true: 底部为 0,顶部为 1
    expect(pointerToVerticalProgress(260, rect, 10, true)).toBe(0);
    expect(pointerToVerticalProgress(160, rect, 10, true)).toBe(0.5);
    expect(pointerToVerticalProgress(60, rect, 10, true)).toBe(1);
  });

  it("projects arc pointers across left, top, and right sectors", () => {
    const rect = { left: 0, top: 0, width: 200, height: 100 };
    // 正上方(12 点) -> 0.5
    expect(pointerToArcProgress(100, 0, rect)).toBeCloseTo(0.5, 4);
    // 正左方(-90°) -> (-90 - -110) / 220
    expect(pointerToArcProgress(0, 78, rect)).toBeCloseTo(20 / 220, 4);
    // 左下方超出 -110° -> 0
    expect(pointerToArcProgress(20, 120, rect)).toBe(0);
    // 右下方超出 +110° -> 1
    expect(pointerToArcProgress(180, 120, rect)).toBe(1);
  });

  it("steps indices via keyboard navigation keys", () => {
    expect(stepIndexByKey("ArrowRight", 2, 5)).toBe(3);
    expect(stepIndexByKey("ArrowUp", 4, 5)).toBe(4);
    expect(stepIndexByKey("ArrowLeft", 2, 5)).toBe(1);
    expect(stepIndexByKey("ArrowDown", 0, 5)).toBe(0);
    expect(stepIndexByKey("Home", 3, 5)).toBe(0);
    expect(stepIndexByKey("End", 1, 5)).toBe(4);
    expect(stepIndexByKey("PageUp", 1, 5)).toBe(3);
    expect(stepIndexByKey("PageDown", 1, 5)).toBe(0);
    expect(stepIndexByKey("Enter", 2, 5)).toBeNull();

    // 垂直控件中 ← / → 不截获，交给 ThinkingColumn 切回模型列表
    expect(stepIndexByKey("ArrowLeft", 2, 5, "vertical")).toBeNull();
    expect(stepIndexByKey("ArrowRight", 2, 5, "vertical")).toBeNull();
    expect(stepIndexByKey("ArrowUp", 2, 5, "vertical")).toBe(3);
    expect(stepIndexByKey("ArrowDown", 2, 5, "vertical")).toBe(1);
  });
});
