import { describe, expect, it } from "vite-plus/test";
import {
  FIT_MARGIN,
  MAX_SCALE,
  clampScale,
  clampView,
  fitScale,
  isFit,
  stepIndex,
  toggledScale,
  zoomAt,
} from "./viewport.ts";

describe("fitScale", () => {
  it("shrinks big images to fit inside the margin and never upscales small ones", () => {
    const stage = { width: 1000 + FIT_MARGIN * 2, height: 500 + FIT_MARGIN * 2 };
    expect(fitScale({ width: 2000, height: 500 }, stage)).toBe(0.5);
    expect(fitScale({ width: 500, height: 1000 }, stage)).toBe(0.5);
    expect(fitScale({ width: 100, height: 100 }, stage)).toBe(1);
  });

  it("survives empty sizes", () => {
    expect(fitScale({ width: 0, height: 0 }, { width: 0, height: 0 })).toBe(1);
    expect(fitScale({ width: 10, height: 10 }, { width: 0, height: 0 })).toBeGreaterThan(0);
  });
});

describe("clampScale", () => {
  it("stays between the fit scale and the maximum", () => {
    expect(clampScale(0.1, 0.4)).toBe(0.4);
    expect(clampScale(100, 0.4)).toBe(MAX_SCALE);
    expect(clampScale(2, 0.4)).toBe(2);
  });
});

describe("clampView", () => {
  const natural = { width: 1000, height: 500 };
  const stage = { width: 400, height: 400 };

  it("centers axes where the image is smaller than the stage", () => {
    expect(clampView({ scale: 0.3, x: 50, y: 50 }, natural, stage)).toEqual({
      scale: 0.3,
      x: 0,
      y: 0,
    });
  });

  it("keeps the image edge from leaving the stage on overflowing axes", () => {
    // 宽 1000 * 1 = 1000,比舞台多 600,单边最多偏 300;高 500 比舞台多 100,单边最多偏 50
    expect(clampView({ scale: 1, x: 999, y: -999 }, natural, stage)).toEqual({
      scale: 1,
      x: 300,
      y: -50,
    });
  });
});

describe("zoomAt", () => {
  it("keeps the point under the cursor fixed", () => {
    const view = { scale: 1, x: 10, y: -20 };
    const point = { x: 100, y: 50 };
    const next = zoomAt(view, 2, point);
    // 点在图片里的位置 = (point - offset) / scale,缩放前后不变
    expect((point.x - next.x) / next.scale).toBeCloseTo((point.x - view.x) / view.scale);
    expect((point.y - next.y) / next.scale).toBeCloseTo((point.y - view.y) / view.scale);
  });

  it("zooming around the center only changes the scale when centered", () => {
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 3, { x: 0, y: 0 })).toEqual({ scale: 3, x: 0, y: 0 });
  });
});

describe("toggledScale", () => {
  it("goes to actual size when fitted, back to fit when zoomed", () => {
    expect(toggledScale(0.4, 0.4)).toBe(1);
    expect(toggledScale(1, 0.4)).toBe(0.4);
  });

  it("doubles images that already fit at actual size", () => {
    expect(toggledScale(1, 1)).toBe(2);
    expect(toggledScale(2, 1)).toBe(1);
  });
});

describe("isFit", () => {
  it("tolerates float noise", () => {
    expect(isFit(0.4000001, 0.4)).toBe(true);
    expect(isFit(0.5, 0.4)).toBe(false);
  });
});

describe("stepIndex", () => {
  it("stops at both ends", () => {
    expect(stepIndex(0, -1, 3)).toBe(0);
    expect(stepIndex(2, 1, 3)).toBe(2);
    expect(stepIndex(1, 1, 3)).toBe(2);
    expect(stepIndex(0, 1, 0)).toBe(0);
  });
});
