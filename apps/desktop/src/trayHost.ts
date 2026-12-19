import { app, BrowserWindow, Menu, nativeImage, nativeTheme, screen, shell, Tray } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import {
  buildTrayUrl,
  parseTrayAction,
  parseTrayHeightTitle,
  TRAY_REFRESH_EVENT,
} from "@zulv/shared/tray";
import { messages } from "./i18n.ts";
import { externalUrl, isSameOrigin } from "./navigation.ts";
import type { ServerHandle } from "./serverProcess.ts";
import {
  buildTrayContextMenuTemplate,
  clampTrayPopoverHeight,
  DEFAULT_TRAY_POPOVER_HEIGHT,
  DEFAULT_TRAY_STATE,
  parseTrayState,
  resolveTrayPopoverBounds,
  shouldOpenTrayPopover,
  TRAY_POPOVER_WIDTH,
  type TrayState,
} from "./tray.ts";

export interface TrayController {
  readonly isEnabled: () => boolean;
  readonly setEnabled: (enabled: boolean) => void;
  readonly toggleEnabled: () => void;
  readonly refreshLocale: () => void;
  readonly dispose: () => void;
}

export interface CreateTrayControllerOptions {
  readonly iconPath: string;
  readonly stateFile: string;
  readonly getServer: () => ServerHandle | null;
  readonly openApp: () => void;
  readonly openUsage: () => void;
  readonly openSettings: () => void;
  readonly onStateChange: () => void;
}

function loadTrayState(stateFile: string): TrayState {
  try {
    return parseTrayState(JSON.parse(readFileSync(stateFile, "utf8")));
  } catch {
    return DEFAULT_TRAY_STATE;
  }
}

function saveTrayState(stateFile: string, state: TrayState): void {
  try {
    writeFileSync(stateFile, JSON.stringify(state));
  } catch {
    // 写盘失败只影响下次启动记住开关，不打扰用户
  }
}

const popoverBg = () => (nativeTheme.shouldUseDarkColors ? "#080c16" : "#e6eaf2");

/**
 * macOS 菜单栏图标与余额浮层控制器。
 * 浮层窗口懒创建（首次点击图标才创建），失焦只隐藏不销毁以保证下次毫秒级弹出；
 * 关闭菜单栏图标或退出应用时销毁浮层并释放内存。
 */
export function createTrayController(options: CreateTrayControllerOptions): TrayController {
  let state = loadTrayState(options.stateFile);
  let tray: Tray | null = null;
  let popover: BrowserWindow | null = null;
  let popoverLoaded = false;
  let popoverHeight = DEFAULT_TRAY_POPOVER_HEIGHT;
  let lastBlurHideAt = 0;
  let disposing = false;

  const hidePopover = () => {
    if (popover !== null && !popover.isDestroyed() && popover.isVisible()) popover.hide();
  };

  const destroyPopover = () => {
    if (popover === null) return;
    const target = popover;
    popover = null;
    popoverLoaded = false;
    if (!target.isDestroyed()) target.destroy();
  };

  const dispatchRefresh = () => {
    if (popover === null || popover.isDestroyed() || !popoverLoaded) return;
    void popover.webContents
      .executeJavaScript(
        `window.dispatchEvent(new CustomEvent(${JSON.stringify(TRAY_REFRESH_EVENT)}))`,
      )
      .catch(() => {});
  };

  const applyPopoverBounds = (win: BrowserWindow) => {
    if (tray === null || tray.isDestroyed() || win.isDestroyed()) return;
    const trayBounds = tray.getBounds();
    const display = screen.getDisplayMatching(trayBounds);
    const height = clampTrayPopoverHeight(popoverHeight, display.workArea.height);
    win.setBounds(
      resolveTrayPopoverBounds(trayBounds, display.workArea, {
        width: TRAY_POPOVER_WIDTH,
        height,
      }),
      false,
    );
  };

  const ensurePopover = (handle: ServerHandle): BrowserWindow => {
    if (popover !== null && !popover.isDestroyed()) return popover;
    popoverLoaded = false;
    const win = new BrowserWindow({
      width: TRAY_POPOVER_WIDTH,
      height: popoverHeight,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hiddenInMissionControl: true,
      hasShadow: true,
      roundedCorners: true,
      backgroundColor: popoverBg(),
      webPreferences: {
        // 同主窗口一样零 preload、全沙箱：通过同源 WebSocket 与服务端通信
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    // skipTransformProcessType: true 避免 Electron 把进程临时切到 UIElementApplication 导致 Dock 图标闪烁或消失
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    win.on("blur", () => {
      if (!win.isDestroyed() && win.isVisible()) {
        lastBlurHideAt = Date.now();
        win.hide();
      }
    });
    win.on("close", (event) => {
      if (!disposing) {
        event.preventDefault();
        win.hide();
      }
    });
    win.on("closed", () => {
      if (popover === win) {
        popover = null;
        popoverLoaded = false;
      }
    });
    win.webContents.on("did-finish-load", () => {
      popoverLoaded = true;
    });
    win.on("page-title-updated", (event, title) => {
      event.preventDefault();
      const reported = parseTrayHeightTitle(title);
      if (reported === null) return;
      const next = clampTrayPopoverHeight(reported);
      if (next === popoverHeight) return;
      popoverHeight = next;
      applyPopoverBounds(win);
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      const action = parseTrayAction(url);
      if (action !== null) {
        hidePopover();
        if (action === "open-app") options.openApp();
        else if (action === "open-usage") options.openUsage();
        else if (action === "open-settings") options.openSettings();
        return { action: "deny" };
      }
      const external = externalUrl(url);
      if (external !== null) {
        hidePopover();
        void shell.openExternal(external);
      }
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, url) => {
      if (isSameOrigin(url, handle.origin)) return;
      event.preventDefault();
      const external = externalUrl(url);
      if (external !== null) {
        hidePopover();
        void shell.openExternal(external);
      }
    });
    popover = win;
    void win.loadURL(buildTrayUrl(handle.url));
    return win;
  };

  const showPopover = () => {
    const handle = options.getServer();
    if (tray === null || handle === null) return;
    const win = ensurePopover(handle);
    applyPopoverBounds(win);
    win.show();
    win.focus();
    dispatchRefresh();
  };

  const onThemeUpdated = () => {
    if (popover !== null && !popover.isDestroyed()) popover.setBackgroundColor(popoverBg());
  };
  nativeTheme.on("updated", onThemeUpdated);

  const createTray = () => {
    if (tray !== null) return;
    const icon = nativeImage.createFromPath(options.iconPath);
    icon.setTemplateImage(true);
    const instance = new Tray(icon);
    instance.setToolTip(messages().tray.tooltip);
    instance.on("click", () => {
      const visible = popover !== null && !popover.isDestroyed() && popover.isVisible();
      if (shouldOpenTrayPopover(visible, Date.now(), lastBlurHideAt)) showPopover();
      else hidePopover();
    });
    instance.on("right-click", () => {
      hidePopover();
      const current = messages();
      const menu = Menu.buildFromTemplate(
        buildTrayContextMenuTemplate({
          appName: app.getName(),
          messages: current.tray,
          quitLabel: current.menu.quit(app.getName()),
          openApp: options.openApp,
          openUsage: options.openUsage,
          hideIcon: () => setEnabled(false),
          quit: () => app.quit(),
        }),
      );
      instance.popUpContextMenu(menu);
    });
    tray = instance;
  };

  const destroyTray = () => {
    destroyPopover();
    if (tray !== null) {
      tray.destroy();
      tray = null;
    }
  };

  const setEnabled = (enabled: boolean) => {
    if (state.enabled === enabled && (enabled ? tray !== null : tray === null)) return;
    state = { enabled };
    saveTrayState(options.stateFile, state);
    if (enabled) createTray();
    else destroyTray();
    options.onStateChange();
  };

  if (state.enabled) createTray();

  return {
    isEnabled: () => state.enabled,
    setEnabled,
    toggleEnabled: () => setEnabled(!state.enabled),
    refreshLocale: () => {
      if (tray !== null && !tray.isDestroyed()) tray.setToolTip(messages().tray.tooltip);
    },
    dispose: () => {
      disposing = true;
      nativeTheme.removeListener("updated", onThemeUpdated);
      destroyTray();
    },
  };
}
