import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_WINDOW_SIZE,
  parseWindowState,
  resolveInitialBounds,
  sameWindowState,
  type WindowState,
} from "./windowState.ts";

const display = { x: 0, y: 0, width: 1920, height: 1080 };
const saved: WindowState = {
  bounds: { x: 100, y: 80, width: 1000, height: 700 },
  maximized: false,
};

describe("parseWindowState", () => {
  it("accepts a complete record", () => {
    expect(parseWindowState({ bounds: saved.bounds, maximized: true })).toEqual({
      bounds: saved.bounds,
      maximized: true,
    });
  });

  it("treats a missing or non-true maximized flag as false", () => {
    expect(parseWindowState({ bounds: saved.bounds })?.maximized).toBe(false);
    expect(parseWindowState({ bounds: saved.bounds, maximized: "yes" })?.maximized).toBe(false);
  });

  it.each([
    null,
    "x",
    {},
    { bounds: null },
    { bounds: { x: 1, y: 2, width: 1000 } },
    { bounds: { x: 1.5, y: 2, width: 1000, height: 700 } },
    { bounds: { x: 1, y: 2, width: 100, height: 700 } },
    { bounds: { x: 1, y: 2, width: 1000, height: 100 } },
  ])("rejects %j", (value) => {
    expect(parseWindowState(value)).toBeNull();
  });
});

describe("resolveInitialBounds", () => {
  it("restores bounds that fit on a connected display", () => {
    expect(resolveInitialBounds(saved, [display])).toEqual(saved.bounds);
  });

  it("restores bounds on a secondary display", () => {
    const second = { x: 1920, y: 0, width: 1920, height: 1080 };
    const onSecond: WindowState = {
      ...saved,
      bounds: { x: 2000, y: 50, width: 1000, height: 700 },
    };
    expect(resolveInitialBounds(onSecond, [display, second])).toEqual(onSecond.bounds);
  });

  it("falls back to the default size without a record", () => {
    expect(resolveInitialBounds(null, [display])).toEqual(DEFAULT_WINDOW_SIZE);
  });

  it("falls back when the display it was on is gone", () => {
    const onSecond: WindowState = {
      ...saved,
      bounds: { x: 2000, y: 50, width: 1000, height: 700 },
    };
    expect(resolveInitialBounds(onSecond, [display])).toEqual(DEFAULT_WINDOW_SIZE);
  });

  it("falls back when the window straddles displays", () => {
    const second = { x: 1920, y: 0, width: 1920, height: 1080 };
    const straddle: WindowState = {
      ...saved,
      bounds: { x: 1500, y: 50, width: 1000, height: 700 },
    };
    expect(resolveInitialBounds(straddle, [display, second])).toEqual(DEFAULT_WINDOW_SIZE);
  });

  it("tolerates 1px past the display edge", () => {
    const snapped: WindowState = { ...saved, bounds: { x: -1, y: 0, width: 1921, height: 1080 } };
    expect(resolveInitialBounds(snapped, [display])).toEqual(snapped.bounds);
  });

  it("falls back when no display is reported", () => {
    expect(resolveInitialBounds(saved, [])).toEqual(DEFAULT_WINDOW_SIZE);
  });
});

describe("sameWindowState", () => {
  it("compares bounds and the maximized flag", () => {
    expect(sameWindowState(saved, { ...saved })).toBe(true);
    expect(sameWindowState(saved, { ...saved, maximized: true })).toBe(false);
    expect(sameWindowState(saved, { ...saved, bounds: { ...saved.bounds, width: 1001 } })).toBe(
      false,
    );
  });
});
