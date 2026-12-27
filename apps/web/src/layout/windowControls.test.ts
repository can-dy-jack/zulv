import { describe, expect, it } from "vite-plus/test";
import { zulvDark } from "../theme/presets/zulv-dark.ts";
import { zulvLight } from "../theme/presets/zulv-light.ts";
import { hexColor, overlayColorsOf } from "./windowControls.ts";

describe("hexColor", () => {
  it("normalizes the hex forms and drops the alpha", () => {
    expect(hexColor("#FFF")).toBe("#ffffff");
    expect(hexColor(" #111112 ")).toBe("#111112");
    expect(hexColor("#11111280")).toBe("#111112");
  });

  it("gives up on other notations", () => {
    expect(hexColor("rgb(1, 2, 3)")).toBeNull();
    expect(hexColor("color-mix(in srgb, red, blue)")).toBeNull();
    expect(hexColor("#12345")).toBeNull();
  });
});

describe("overlayColorsOf", () => {
  it("uses the panel background and the secondary text of the theme", () => {
    expect(overlayColorsOf(zulvDark)).toEqual({ background: "#111112", symbol: "#a1a1a8" });
    expect(overlayColorsOf(zulvLight)).toEqual({ background: "#ffffff", symbol: "#52525b" });
  });

  it("falls back by color scheme when a custom theme uses other notations", () => {
    const tokens = { ...zulvLight.tokens, "bg-panel": "rgb(250 250 250)", "text-2": "gray" };
    expect(overlayColorsOf({ colorScheme: "light", tokens })).toEqual({
      background: "#ffffff",
      symbol: "#000000",
    });
    expect(overlayColorsOf({ colorScheme: "dark", tokens })).toEqual({
      background: "#000000",
      symbol: "#ffffff",
    });
  });
});
