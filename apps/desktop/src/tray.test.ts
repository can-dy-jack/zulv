import { describe, expect, it } from "vite-plus/test";
import { messages, setLocale } from "./i18n.ts";
import {
  BLUR_REOPEN_DEBOUNCE_MS,
  buildTrayContextMenuTemplate,
  clampTrayPopoverHeight,
  DEFAULT_TRAY_STATE,
  parseTrayState,
  resolveTrayPopoverBounds,
  shouldOpenTrayPopover,
  TRAY_POPOVER_MAX_HEIGHT,
  TRAY_POPOVER_MIN_HEIGHT,
  TRAY_POPOVER_SIZE,
} from "./tray.ts";

describe("parseTrayState", () => {
  it("defaults to enabled when missing or malformed", () => {
    expect(parseTrayState(null)).toEqual(DEFAULT_TRAY_STATE);
    expect(parseTrayState({})).toEqual({ enabled: true });
    expect(parseTrayState({ enabled: "yes" })).toEqual({ enabled: true });
  });

  it("reads explicit boolean state", () => {
    expect(parseTrayState({ enabled: false })).toEqual({ enabled: false });
    expect(parseTrayState({ enabled: true })).toEqual({ enabled: true });
  });
});

describe("resolveTrayPopoverBounds", () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };

  it("centers below the macOS menu bar icon", () => {
    const bounds = resolveTrayPopoverBounds({ x: 1100, y: 0, width: 28, height: 25 }, workArea);
    expect(bounds).toEqual({
      x: 1100 + 14 - TRAY_POPOVER_SIZE.width / 2,
      y: 31,
      width: TRAY_POPOVER_SIZE.width,
      height: TRAY_POPOVER_SIZE.height,
    });
  });

  it("clamps horizontally when the icon is close to the right screen edge", () => {
    const bounds = resolveTrayPopoverBounds({ x: 1400, y: 0, width: 28, height: 25 }, workArea);
    expect(bounds.x).toBe(1440 - TRAY_POPOVER_SIZE.width - 8);
    expect(bounds.y).toBe(31);
  });

  it("respects notch displays where workArea.y is below trayBounds bottom", () => {
    const notchWorkArea = { x: 0, y: 37, width: 1512, height: 945 };
    const bounds = resolveTrayPopoverBounds(
      { x: 1100, y: 0, width: 28, height: 24 },
      notchWorkArea,
    );
    expect(bounds.y).toBe(43);
  });

  it("places above the taskbar when the tray sits near the bottom", () => {
    const bottomWorkArea = { x: 0, y: 0, width: 1920, height: 1040 };
    const bounds = resolveTrayPopoverBounds(
      { x: 1700, y: 1040, width: 24, height: 40 },
      bottomWorkArea,
    );
    expect(bounds.y).toBe(1040 - TRAY_POPOVER_SIZE.height - 6);
  });

  it("clamps reported content height within min, max, and screen workArea", () => {
    expect(clampTrayPopoverHeight(40)).toBe(TRAY_POPOVER_MIN_HEIGHT);
    expect(clampTrayPopoverHeight(288)).toBe(288);
    expect(clampTrayPopoverHeight(900)).toBe(TRAY_POPOVER_MAX_HEIGHT);
    expect(clampTrayPopoverHeight(500, 400)).toBe(384);
  });
});

describe("shouldOpenTrayPopover", () => {
  it("hides when already visible", () => {
    expect(shouldOpenTrayPopover(true, 1000, 0)).toBe(false);
  });

  it("suppresses immediate reopen right after blur-hide", () => {
    expect(shouldOpenTrayPopover(false, 1050, 1000)).toBe(false);
    expect(shouldOpenTrayPopover(false, 1000 + BLUR_REOPEN_DEBOUNCE_MS, 1000)).toBe(true);
  });
});

describe("buildTrayContextMenuTemplate", () => {
  it("wires open, usage, hide, and quit actions with localized labels", () => {
    setLocale("zh-CN");
    const ran: string[] = [];
    const items = buildTrayContextMenuTemplate({
      appName: "zulv",
      messages: messages().tray,
      quitLabel: messages().menu.quit("zulv"),
      openApp: () => ran.push("open"),
      openUsage: () => ran.push("usage"),
      hideIcon: () => ran.push("hide"),
      quit: () => ran.push("quit"),
    });
    const clickable = items.filter((item) => item.type !== "separator");
    expect(clickable.map((item) => item.label)).toEqual([
      "打开 zulv",
      "查看全部余额…",
      "隐藏菜单栏图标",
      "退出 zulv",
    ]);
    for (const item of clickable) (item.click as () => void)();
    expect(ran).toEqual(["open", "usage", "hide", "quit"]);
  });
});
