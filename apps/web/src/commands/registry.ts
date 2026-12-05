import { useEffect, useRef } from "react";
import { isMacPlatform, isShortcutId, matchesShortcut, SHORTCUTS } from "./shortcuts.ts";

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

/**
 * 全局快捷键:命中 SHORTCUTS 里的组合键就执行同 id 的命令。
 * 有对话框打开时只放行命令面板自己(用来关闭它),其他快捷键不穿透到后面的界面。
 */
export function useShortcutHost(): void {
  useEffect(() => {
    const mac = isMacPlatform();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const dialogOpen = document.querySelector('[role="dialog"]') !== null;
      for (const command of listCommands()) {
        if (!isShortcutId(command.id) || !matchesShortcut(event, SHORTCUTS[command.id].keys, mac))
          continue;
        if (dialogOpen && command.id !== "palette") continue;
        event.preventDefault();
        command.run();
        return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
