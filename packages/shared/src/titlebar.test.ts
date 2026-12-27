import { describe, expect, it } from "vite-plus/test";
import { overlayColors, parseTitlebarAction, titlebarActionUrl } from "./titlebar.ts";

describe("titlebar actions", () => {
  it("round-trips the overlay colors and the menu position", () => {
    const overlay = { kind: "overlay", background: "#111112", symbol: "#a1a1a8" } as const;
    expect(parseTitlebarAction(titlebarActionUrl(overlay))).toEqual(overlay);
    expect(parseTitlebarAction(titlebarActionUrl({ kind: "menu", x: 8.4, y: 40 }))).toEqual({
      kind: "menu",
      x: 8,
      y: 40,
    });
    // Chromium 规范化后可能多出结尾的 `/`
    expect(parseTitlebarAction("zulv-titlebar://menu/?x=0&y=40")).toEqual({
      kind: "menu",
      x: 0,
      y: 40,
    });
    expect(
      parseTitlebarAction("zulv-titlebar://overlay?background=%23FFFFFF&symbol=%2352525B"),
    ).toEqual({ kind: "overlay", background: "#ffffff", symbol: "#52525b" });
  });

  it("rejects anything else", () => {
    for (const url of [
      "zulv-titlebar://overlay?background=red&symbol=%23000000",
      "zulv-titlebar://overlay?background=%23000000",
      "zulv-titlebar://overlay?background=%23000000&symbol=%23000000;x",
      "zulv-titlebar://menu?x=-1&y=0",
      "zulv-titlebar://menu?x=abc&y=0",
      "zulv-titlebar://menu/evil?x=1&y=1",
      "zulv-titlebar://quit",
      "zulv-tray://open-app",
      "https://example.com/?x=1",
    ])
      expect(parseTitlebarAction(url), url).toBeNull();
  });
});

describe("overlayColors", () => {
  it("keeps the page color's RGB but makes it transparent, so the native hover shade fits the theme", () => {
    expect(overlayColors("#ffffff", "#52525b")).toEqual({
      color: "rgba(255, 255, 255, 0)",
      symbolColor: "#52525b",
    });
    expect(overlayColors("#111112", "#a1a1a8").color).toBe("rgba(17, 17, 18, 0)");
  });

  it("never sends an all-zero color, which some versions read as unset", () => {
    expect(overlayColors("#000000", "#ffffff").color).toBe("rgba(1, 1, 1, 0)");
  });
});
