import { useEffect, useRef } from "react";
import { MENU_COMMAND_EVENT } from "@zulv/shared/shortcuts";
import { getShortcutKeys, isMacPlatform, isShortcutId, matchesShortcut } from "./shortcuts.ts";

export interface AppCommand {
  /** 在 SHORTCUTS 里登记过的 id 会自动绑定快捷键。 */
  readonly id: string;
  readonly title: string;
  /** 命令面板里的分组标题。 */
  readonly group: string;
  readonly keywords?: ReadonlyArray<string>;
  /** false 时既不出现在面板里,也不响应快捷键。 */
  readonly enabled?: boolean;
  /** 只响应快捷键,不出现在命令面板里。 */
  readonly hidden?: boolean;
  readonly run: () => void;
}

interface Source {
  readonly get: () => ReadonlyArray<AppCommand>;
}

const sources = new Set<Source>();

/** 当前所有可用的命令。谁渲染着谁的命令:线程页卸载后它的命令自然消失。 */
export function listCommands(): AppCommand[] {
  return [...sources]
    .flatMap((source) => source.get())
    .filter((command) => command.enabled !== false);
}

/** 注册一组命令。每次渲染可以传新的数组(闭包始终是最新的),只在挂载/卸载时进出注册表。 */
export function useCommands(commands: ReadonlyArray<AppCommand>): void {
  const latest = useRef(commands);
  latest.current = commands;
  useEffect(() => {
    const source: Source = { get: () => latest.current };
    sources.add(source);
    return () => void sources.delete(source);
  }, []);
}

const dialogOpen = () => document.querySelector('[role="dialog"]') !== null;

/**
 * 全局快捷键 + 桌面菜单:命中 SHORTCUTS 里的组合键,或收到桌面菜单派发的 MENU_COMMAND_EVENT,就执行同 id 的命令。
 * 有对话框打开时只放行命令面板自己(用来关闭它),其他命令不穿透到后面的界面。
 * 页面处理了的组合键会 preventDefault,Electron 就不再触发菜单上同一个 accelerator;没处理的(比如对话框开着)
 * 会再从菜单绕回来,所以菜单这条路也要按同样的规则拦。
 */
export function useShortcutHost(): void {
  useEffect(() => {
    const mac = isMacPlatform();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const blocked = dialogOpen();
      for (const command of listCommands()) {
        if (!isShortcutId(command.id) || !matchesShortcut(event, getShortcutKeys(command.id), mac))
          continue;
        if (blocked && command.id !== "palette") continue;
        event.preventDefault();
        command.run();
        return;
      }
    };
    const onMenuCommand = (event: Event) => {
      const id: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof id !== "string" || (id !== "palette" && dialogOpen())) return;
      listCommands()
        .find((command) => command.id === id)
        ?.run();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(MENU_COMMAND_EVENT, onMenuCommand);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(MENU_COMMAND_EVENT, onMenuCommand);
    };
  }, []);
}
