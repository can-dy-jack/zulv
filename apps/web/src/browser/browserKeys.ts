import type { BrowserCommand } from "@zulv/shared/browser";

type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/**
 * 焦点在浏览器标签页里(地址栏、工具栏)时的快捷键:⌘L 聚焦地址栏、⌘R 刷新、⌘[ / ⌘] 后退前进
 * (其他平台是 Ctrl)。它们优先于同键位的全局命令(聚焦输入框、整页前进后退)。
 * 焦点在网页里时同样的键由桌面壳的 before-input-event 拦下(apps/desktop/src/browserGuest.ts)。纯函数,方便测试。
 */
export function browserShortcut(event: KeyLike, mac: boolean): BrowserCommand | null {
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod || event.altKey || event.shiftKey) return null;
  switch (event.key.toLowerCase()) {
    case "l":
      return "focus-address";
    case "r":
      return "reload";
    case "[":
      return "back";
    case "]":
      return "forward";
    default:
      return null;
  }
}
