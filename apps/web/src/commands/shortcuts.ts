import { parseChord } from "@zulv/shared/shortcuts";

// 快捷键表本身在 @zulv/shared/shortcuts(桌面菜单也读它),这里只放网页侧的匹配和显示。
export { isShortcutId, parseChord, SHORTCUTS, type ShortcutId } from "@zulv/shared/shortcuts";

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
