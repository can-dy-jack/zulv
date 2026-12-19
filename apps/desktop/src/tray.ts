import type { MenuItemConstructorOptions } from "electron";
import type { TrayMessages } from "./i18n.ts";
import type { Bounds } from "./windowState.ts";

/**
 * macOS 菜单栏图标与余额浮层的纯逻辑（状态解析、浮层定位、防抖、右键菜单模板）。
 * Electron 接线在 trayHost.ts / main.ts，这里不引 Electron 运行时，方便在 Node 下单测。
 */

export const TRAY_POPOVER_WIDTH = 316;
export const TRAY_POPOVER_MIN_HEIGHT = 104;
export const TRAY_POPOVER_MAX_HEIGHT = 520;
export const DEFAULT_TRAY_POPOVER_HEIGHT = 220;
export const TRAY_POPOVER_SIZE = {
  width: TRAY_POPOVER_WIDTH,
  height: DEFAULT_TRAY_POPOVER_HEIGHT,
} as const;
const SCREEN_MARGIN = 8;
const TRAY_GAP = 6;

/** 把页面上报的内容高度钳制在合理区间与当前屏幕工作区高度之内。 */
export function clampTrayPopoverHeight(height: number, workAreaHeight?: number): number {
  const screenCap =
    workAreaHeight === undefined
      ? TRAY_POPOVER_MAX_HEIGHT
      : Math.max(TRAY_POPOVER_MIN_HEIGHT, workAreaHeight - SCREEN_MARGIN * 2);
  const max = Math.min(TRAY_POPOVER_MAX_HEIGHT, screenCap);
  return Math.min(max, Math.max(TRAY_POPOVER_MIN_HEIGHT, Math.round(height)));
}
/** macOS 上点击已展开浮层对应的托盘图标时，会先触发 blur 隐藏再触发 click；在这个窗口内不再重新打开。 */
export const BLUR_REOPEN_DEBOUNCE_MS = 200;

export interface TrayState {
  readonly enabled: boolean;
}

export const DEFAULT_TRAY_STATE: TrayState = { enabled: true };

/** 解析持久化在 userData 里的开关状态；缺失或损坏时回退到默认显示。 */
export function parseTrayState(value: unknown): TrayState {
  if (typeof value !== "object" || value === null) return DEFAULT_TRAY_STATE;
  const { enabled } = value as { enabled?: unknown };
  return typeof enabled === "boolean" ? { enabled } : DEFAULT_TRAY_STATE;
}

/**
 * 计算菜单栏浮层的位置：水平以托盘图标居中并钳制在当前显示器工作区内；
 * 垂直紧贴菜单栏下方（刘海屏工作区下移时取更大的 y，不盖住菜单栏），若托盘在底部则贴在上方。
 */
export function resolveTrayPopoverBounds(
  trayBounds: Bounds,
  workArea: Bounds,
  size: { readonly width: number; readonly height: number } = TRAY_POPOVER_SIZE,
): Bounds {
  const minX = workArea.x + SCREEN_MARGIN;
  const maxX = Math.max(minX, workArea.x + workArea.width - size.width - SCREEN_MARGIN);
  const centeredX = Math.round(trayBounds.x + trayBounds.width / 2 - size.width / 2);
  const x = Math.min(maxX, Math.max(minX, centeredX));

  const isTopBar = trayBounds.y + trayBounds.height / 2 < workArea.y + workArea.height / 2;
  const minY = workArea.y + TRAY_GAP;
  const maxY = Math.max(minY, workArea.y + workArea.height - size.height - TRAY_GAP);
  const idealY = isTopBar
    ? Math.max(workArea.y, trayBounds.y + trayBounds.height) + TRAY_GAP
    : trayBounds.y - size.height - TRAY_GAP;
  const y = Math.min(maxY, Math.max(minY, Math.round(idealY)));

  return { x, y, width: size.width, height: size.height };
}

/** 判断左键点击托盘图标时应该打开浮层还是保持关闭（避免 blur 隐藏后立刻又弹回）。 */
export function shouldOpenTrayPopover(
  isVisible: boolean,
  now: number,
  lastBlurHideAt: number,
  debounceMs = BLUR_REOPEN_DEBOUNCE_MS,
): boolean {
  if (isVisible) return false;
  return now - lastBlurHideAt >= debounceMs;
}

export interface TrayContextMenuOptions {
  readonly appName: string;
  readonly messages: TrayMessages;
  readonly quitLabel: string;
  readonly openApp: () => void;
  readonly openUsage: () => void;
  readonly hideIcon: () => void;
  readonly quit: () => void;
}

/** 菜单栏图标右键菜单模板（纯函数，方便测试）。 */
export function buildTrayContextMenuTemplate({
  messages: m,
  quitLabel,
  openApp,
  openUsage,
  hideIcon,
  quit,
}: TrayContextMenuOptions): MenuItemConstructorOptions[] {
  return [
    { label: m.openApp, click: openApp },
    { label: m.openUsage, click: openUsage },
    { type: "separator" },
    { label: m.hideIcon, click: hideIcon },
    { type: "separator" },
    { label: quitLabel, click: quit },
  ];
}
