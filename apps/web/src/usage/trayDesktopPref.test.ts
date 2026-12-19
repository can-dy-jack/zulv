import { describe, expect, it } from "vite-plus/test";
import { isMacDesktop, parseTrayEnabled } from "./trayDesktopPref.ts";

describe("trayDesktopPref", () => {
  it("detects macOS Electron desktop userAgent only", () => {
    expect(
      isMacDesktop(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Electron/39.0.0 Safari/537.36",
      ),
    ).toBe(true);
    expect(
      isMacDesktop(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
      ),
    ).toBe(false);
    expect(
      isMacDesktop(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Electron/39.0.0 Safari/537.36",
      ),
    ).toBe(false);
  });

  it("defaults tray enabled to true unless explicitly stored as false", () => {
    expect(parseTrayEnabled(null)).toBe(true);
    expect(parseTrayEnabled("")).toBe(true);
    expect(parseTrayEnabled("true")).toBe(true);
    expect(parseTrayEnabled("false")).toBe(false);
  });
});
