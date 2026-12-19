import { describe, expect, it } from "vite-plus/test";
import {
  buildTrayUrl,
  formatTrayHeightTitle,
  parseTrayAction,
  parseTrayHeightTitle,
  TRAY_ACTIONS,
  trayActionUrl,
} from "./tray.ts";

describe("tray shared helpers", () => {
  it("round-trips every valid tray action url", () => {
    for (const action of TRAY_ACTIONS) {
      expect(parseTrayAction(trayActionUrl(action))).toBe(action);
      expect(parseTrayAction(`${trayActionUrl(action)}/`)).toBe(action);
    }
  });

  it("rejects unknown tray actions and external urls", () => {
    expect(parseTrayAction("zulv-tray://quit")).toBeNull();
    expect(parseTrayAction("zulv-tray://open-app?foo=1")).toBeNull();
    expect(parseTrayAction("https://example.com")).toBeNull();
    expect(parseTrayAction("javascript:alert(1)")).toBeNull();
  });

  it("builds the /tray url while preserving origin and owner token hash", () => {
    expect(buildTrayUrl("http://127.0.0.1:4731/#token=secret123")).toBe(
      "http://127.0.0.1:4731/tray#token=secret123",
    );
    expect(buildTrayUrl("http://127.0.0.1:4731/threads/abc?x=1#token=abc")).toBe(
      "http://127.0.0.1:4731/tray#token=abc",
    );
  });

  it("formats and parses dynamic popover height titles", () => {
    expect(parseTrayHeightTitle(formatTrayHeightTitle(318.4))).toBe(318);
    expect(parseTrayHeightTitle("zulv")).toBeNull();
    expect(parseTrayHeightTitle("zulv-tray-height:0")).toBeNull();
    expect(parseTrayHeightTitle("zulv-tray-height:abc")).toBeNull();
  });
});
