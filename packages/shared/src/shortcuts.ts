/**
 * 快捷键的唯一来源:命令的 id 就是这里的键。网页的命令面板、全局监听、设置里的"快捷键"页,
 * 以及桌面版的应用菜单(apps/desktop/src/menu.ts)都读这张表。
 * 显示名不在这里:网页按 id 读 `shortcuts.<id>`(见 apps/web/src/i18n/locales)。
 * `mod` = macOS 上的 ⌘,其他平台的 Ctrl。不用 alt 组合:macOS 上 alt 会改变 event.key。
 */
export const SHORTCUTS = {
  palette: { keys: "mod+k" },
  settings: { keys: "mod+," },
  "toggle-sidebar": { keys: "mod+b" },
  "new-thread": { keys: "mod+shift+o" },
  "go-back": { keys: "mod+[" },
  "go-forward": { keys: "mod+]" },
  "toggle-terminal": { keys: "mod+j" },
  "toggle-right-panel": { keys: "mod+shift+b" },
  "open-in-editor": { keys: "mod+o" },
  "focus-composer": { keys: "mod+l" },
  "toggle-model-picker": { keys: "mod+shift+m" },
  "find-in-thread": { keys: "mod+f" },
  "toggle-plan-mode": { keys: "mod+shift+p" },
  "toggle-prompt-library": { keys: "mod+shift+l" },
} as const;

export type ShortcutId = keyof typeof SHORTCUTS;

export const isShortcutId = (id: string): id is ShortcutId => id in SHORTCUTS;

/**
 * 桌面菜单点了某个命令:主进程在页面里派发这个事件,`detail` 是命令 id(同网页 `useCommands` 的 id)。
 * 桌面版没有 preload,主进程只能这样(`webContents.executeJavaScript`)把命令交给页面。
 */
export const MENU_COMMAND_EVENT = "zulv:menu-command";

export interface Chord {
  readonly mod: boolean;
  readonly shift: boolean;
  readonly key: string;
}

export function parseChord(keys: string): Chord {
  const parts = keys.toLowerCase().split("+");
  // "mod+," 这类以符号结尾的:最后一段就是键本身
  const key = keys.endsWith("+") ? "+" : parts[parts.length - 1]!;
  return { mod: parts.includes("mod"), shift: parts.includes("shift"), key };
}

/** 转成 Electron 菜单的 accelerator:`mod+shift+o` → `CmdOrCtrl+Shift+O`。 */
export function toAccelerator(keys: string): string {
  const chord = parseChord(keys);
  const key =
    chord.key === "+" ? "Plus" : chord.key.length === 1 ? chord.key.toUpperCase() : chord.key;
  return [chord.mod ? "CmdOrCtrl" : null, chord.shift ? "Shift" : null, key]
    .filter(Boolean)
    .join("+");
}
