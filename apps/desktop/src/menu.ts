import type { MenuItemConstructorOptions } from "electron";
import { isShortcutId, SHORTCUTS, toAccelerator } from "@zulv/shared/shortcuts";
import type { MenuMessages } from "./i18n.ts";

export interface MenuOptions {
  readonly platform: NodeJS.Platform;
  readonly appName: string;
  readonly messages: MenuMessages;
  /** 交给页面执行的命令,id 同网页 `useCommands` 的 id。 */
  readonly runCommand: (id: string) => void;
  /** 在系统文件管理器里打开日志目录(崩溃排查用)。 */
  readonly openLogs: () => void;
  /** 清除内置浏览器分区里的 Cookie、存储和缓存(先确认)。 */
  readonly clearBrowserData: () => void;
  /** macOS 菜单栏图标开关(可选:非 macOS 不显示该项)。 */
  readonly menuBarIcon?: {
    readonly enabled: boolean;
    readonly toggle: () => void;
  };
}

/**
 * 应用菜单。业务命令不在主进程里实现:菜单项只带命令 id,点了由页面去执行(见 runCommand),
 * 所以命令能不能用、有没有对话框挡着,都按网页的规则来;页面里还没注册的命令(比如不在线程页时的终端)点了什么也不发生。
 * 快捷键读 SHORTCUTS,菜单上显示的和网页实际响应的始终一致。
 */
export function buildMenuTemplate({
  platform,
  appName,
  messages: m,
  runCommand,
  openLogs,
  clearBrowserData,
  menuBarIcon,
}: MenuOptions): MenuItemConstructorOptions[] {
  const mac = platform === "darwin";
  const separator: MenuItemConstructorOptions = { type: "separator" };
  const command = (id: string, label: string): MenuItemConstructorOptions => ({
    label,
    click: () => runCommand(id),
    // 组合键由页面自己的 keydown 处理(它会 preventDefault,Electron 就不再触发菜单上的同一个);
    // Windows/Linux 上干脆不注册,只显示。macOS 不支持 registerAccelerator,靠前面那条保证不会触发两次。
    ...(isShortcutId(id)
      ? { accelerator: toAccelerator(SHORTCUTS[id].keys), registerAccelerator: false }
      : {}),
  });
  const settings = command("settings", m.settings);

  const appMenu: MenuItemConstructorOptions = {
    label: appName,
    submenu: [
      { role: "about", label: m.about(appName) },
      separator,
      settings,
      separator,
      { role: "services", label: m.services },
      separator,
      { role: "hide", label: m.hide(appName) },
      { role: "hideOthers", label: m.hideOthers },
      { role: "unhide", label: m.showAll },
      separator,
      { role: "quit", label: m.quit(appName) },
    ],
  };

  const fileMenu: MenuItemConstructorOptions = {
    label: m.file,
    submenu: [
      command("new-thread", m.newThread),
      command("new-worktree-thread", m.newWorktreeThread),
      separator,
      command("open-in-editor", m.openInEditor),
      separator,
      command("add-project", m.addProject),
      separator,
      ...(mac ? [] : [settings, separator]),
      { role: "close", label: m.closeWindow },
      ...(mac ? [] : [{ role: "quit", label: m.quit(appName) } as const]),
    ],
  };

  const editMenu: MenuItemConstructorOptions = {
    label: m.edit,
    submenu: [
      { role: "undo", label: m.undo },
      { role: "redo", label: m.redo },
      separator,
      { role: "cut", label: m.cut },
      { role: "copy", label: m.copy },
      { role: "paste", label: m.paste },
      { role: "pasteAndMatchStyle", label: m.pasteAndMatchStyle },
      { role: "delete", label: m.delete },
      { role: "selectAll", label: m.selectAll },
      separator,
      command("find-in-thread", m.findInThread),
      ...(mac
        ? [
            separator,
            {
              label: m.speech,
              submenu: [
                { role: "startSpeaking", label: m.startSpeaking },
                { role: "stopSpeaking", label: m.stopSpeaking },
              ],
            } satisfies MenuItemConstructorOptions,
          ]
        : []),
    ],
  };

  const viewMenu: MenuItemConstructorOptions = {
    label: m.view,
    submenu: [
      command("palette", m.commandPalette),
      separator,
      command("toggle-sidebar", m.toggleSidebar),
      command("toggle-terminal", m.toggleTerminal),
      command("toggle-right-panel", m.toggleRightPanel),
      ...(mac && menuBarIcon !== undefined
        ? [
            {
              label: m.showMenuBarIcon,
              type: "checkbox" as const,
              checked: menuBarIcon.enabled,
              click: menuBarIcon.toggle,
            },
          ]
        : []),
      command("focus-composer", m.focusComposer),
      command("toggle-model-picker", m.toggleModelPicker),
      command("toggle-plan-mode", m.togglePlanMode),
      command("toggle-prompt-library", m.togglePromptLibrary),
      separator,
      command("go-back", m.back),
      command("go-forward", m.forward),
      separator,
      { role: "reload", label: m.reload },
      { role: "forceReload", label: m.forceReload },
      { role: "toggleDevTools", label: m.toggleDevTools },
      { label: m.clearBrowserData, click: clearBrowserData },
      separator,
      { role: "resetZoom", label: m.actualSize },
      { role: "zoomIn", label: m.zoomIn },
      { role: "zoomOut", label: m.zoomOut },
      separator,
      { role: "togglefullscreen", label: m.toggleFullScreen },
    ],
  };

  const windowMenu: MenuItemConstructorOptions = {
    role: "windowMenu",
    label: m.window,
    submenu: [
      { role: "minimize", label: m.minimize },
      { role: "zoom", label: m.zoom },
      ...(mac ? [separator, { role: "front", label: m.bringAllToFront } as const] : []),
    ],
  };

  const helpMenu: MenuItemConstructorOptions = {
    role: "help",
    label: m.help,
    submenu: [{ label: m.openLogs, click: openLogs }],
  };

  return [...(mac ? [appMenu] : []), fileMenu, editMenu, viewMenu, windowMenu, helpMenu];
}
