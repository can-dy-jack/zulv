import { describe, expect, it } from "vite-plus/test";
import {
  clampViewport,
  DEVICE_PRESETS,
  fitViewport,
  matchPreset,
  MAX_VIEWPORT,
  MIN_VIEWPORT,
  rotateViewport,
} from "./viewport.ts";

describe("clampViewport", () => {
  it("rounds and clamps each side", () => {
    expect(clampViewport(390.4, 844.6)).toEqual({ width: 390, height: 845 });
    expect(clampViewport(1, 99999)).toEqual({ width: MIN_VIEWPORT, height: MAX_VIEWPORT });
  });

  it("rejects non-finite numbers", () => {
    expect(clampViewport(Number.NaN, 800)).toBeNull();
    expect(clampViewport(800, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("matchPreset", () => {
  it("recognises a preset in either orientation", () => {
    const preset = DEVICE_PRESETS[0]!;
    expect(matchPreset(preset)?.id).toBe(preset.id);
    expect(matchPreset(rotateViewport(preset))?.id).toBe(preset.id);
  });

  it("returns null for custom sizes", () => {
    expect(matchPreset({ width: 500, height: 500 })).toBeNull();
  });
});

describe("fitViewport", () => {
  it("centres a viewport that fits without scaling it up", () => {
    const layout = fitViewport({ width: 800, height: 600 }, { width: 400, height: 300 }, 0);
    expect(layout).toEqual({ width: 400, height: 300, scale: 1, left: 200, top: 150 });
  });

  it("scales down to fit the tighter side, keeping the margin", () => {
    const layout = fitViewport({ width: 500, height: 1000 }, { width: 1000, height: 500 }, 0);
    expect(layout.scale).toBe(0.5);
    expect(layout.left).toBe(0);
    expect(layout.top).toBe(375);
  });

  it("never goes below the minimum scale", () => {
    expect(fitViewport({ width: 10, height: 10 }, { width: 4000, height: 4000 }).scale).toBe(0.1);
  });
});
