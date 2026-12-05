/**
 * 快捷键的唯一来源:命令的 id 就是这里的键。命令面板、全局监听、设置里的"快捷键"页都读这张表。
 * `mod` = macOS 上的 ⌘,其他平台的 Ctrl。不用 alt 组合:macOS 上 alt 会改变 event.key。
 */
export const SHORTCUTS = {
  palette: { title: "打开命令面板", keys: "mod+k" },
  settings: { title: "打开设置", keys: "mod+," },
  "toggle-sidebar": { title: "收起/展开侧栏", keys: "mod+b" },
  "new-thread": { title: "新线程", keys: "mod+shift+o" },
  "go-back": { title: "后退", keys: "mod+[" },
  "go-forward": { title: "前进", keys: "mod+]" },
  "toggle-terminal": { title: "打开/隐藏终端", keys: "mod+j" },
  "focus-composer": { title: "聚焦输入框", keys: "mod+l" },
} as const;

export type ShortcutId = keyof typeof SHORTCUTS;

export const isShortcutId = (id: string): id is ShortcutId => id in SHORTCUTS;

interface Chord {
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

export const isMacPlatform = () => /mac|iphone|ipad/i.test(navigator.platform);

type KeyEventLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

export function matchesShortcut(event: KeyEventLike, keys: string, mac: boolean): boolean {
  const chord = parseChord(keys);
  const mod = mac ? event.metaKey : event.ctrlKey;
  // 另一个平台的修饰键不应误触发(macOS 上 Ctrl+K 不等于 ⌘K)
  if ((mac ? event.ctrlKey : event.metaKey) || event.altKey) return false;
  return (
    mod === chord.mod && event.shiftKey === chord.shift && event.key.toLowerCase() === chord.key
  );
}

export function formatShortcut(keys: string, mac: boolean): string {
  const chord = parseChord(keys);
  const key = chord.key.length === 1 ? chord.key.toUpperCase() : chord.key;
  return mac
    ? `${chord.mod ? "⌘" : ""}${chord.shift ? "⇧" : ""}${key}`
    : [chord.mod ? "Ctrl" : null, chord.shift ? "Shift" : null, key].filter(Boolean).join("+");
}
