import { createStore } from "@zulv/client-runtime/store";
import { useSyncExternalStore } from "react";

/**
 * 照 Dispatch 的 sendShortcut:
 * enter:Enter 发送;mod-enter-multiline:草稿含换行时要 ⌘/Ctrl+Enter 才发送;mod-enter:始终要 ⌘/Ctrl+Enter。
 * Shift+Enter 在所有模式下都换行。
 */
export type SendKey = "enter" | "mod-enter-multiline" | "mod-enter";

export const SEND_KEYS: ReadonlyArray<SendKey> = ["enter", "mod-enter-multiline", "mod-enter"];
export const DEFAULT_SEND_KEY: SendKey = "enter";
export const SEND_KEY_STORAGE_KEY = "zulv.send-key";

const isSendKey = (value: unknown): value is SendKey => SEND_KEYS.includes(value as SendKey);

function load(): SendKey {
  try {
    const raw = localStorage.getItem(SEND_KEY_STORAGE_KEY);
    return isSendKey(raw) ? raw : DEFAULT_SEND_KEY;
  } catch {
    return DEFAULT_SEND_KEY;
  }
}

const store = createStore<SendKey>(load());

export function setSendKey(value: SendKey): void {
  if (value === store.getState()) return;
  try {
    localStorage.setItem(SEND_KEY_STORAGE_KEY, value);
  } catch {
    // 存储不可用时只是不记住
  }
  store.setState(value);
}

const subscribe = (listener: () => void) => store.subscribe(listener);
const getSnapshot = () => store.getState();

export const useSendKey = (): SendKey => useSyncExternalStore(subscribe, getSnapshot);

type KeyEventLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"> & {
  readonly isComposing: boolean;
};

/** 这次按键是不是"发送"。输入法组字中的回车从不发送;Shift/Alt+Enter 留给换行。 */
export function isSendKeyEvent(
  event: KeyEventLike,
  mode: SendKey,
  mac: boolean,
  draft: string,
): boolean {
  if (event.key !== "Enter" || event.isComposing || event.shiftKey || event.altKey) return false;
  if (event.metaKey || event.ctrlKey) return mac ? event.metaKey : event.ctrlKey;
  return mode === "enter" || (mode === "mod-enter-multiline" && !/[\r\n]/.test(draft));
}

/** 当前草稿下触发发送的快捷键展示文本(用于输入框角标和发送按钮提示)。 */
export function sendKeyLabel(mode: SendKey, mac: boolean, draft: string): string {
  const needsMod = mode === "mod-enter" || (mode === "mod-enter-multiline" && /[\r\n]/.test(draft));
  if (!needsMod) return "↵";
  return mac ? "⌘↵" : "Ctrl+↵";
}
