import { createStore } from "@zulv/client-runtime/store";
import { useSyncExternalStore } from "react";

/**
 * 回合进行中发送消息的默认方式(agent 支持插话时才有区别):
 * queue:排队,等这一轮结束后开始;steer:插进正在进行的这一轮(agent 在下一步读到)。
 * 默认排队:排队的还能改成插话、编辑或取消,插进去的却撤不回来。
 * 另一种方式用 ⌘/Ctrl+Shift+Enter。agent 不支持插话时一律排队。
 */
export type BusySend = "steer" | "queue";

export const BUSY_SENDS: ReadonlyArray<BusySend> = ["queue", "steer"];
export const DEFAULT_BUSY_SEND: BusySend = "queue";
export const BUSY_SEND_STORAGE_KEY = "zulv.busy-send";

const isBusySend = (value: unknown): value is BusySend => BUSY_SENDS.includes(value as BusySend);

function load(): BusySend {
  try {
    const raw = localStorage.getItem(BUSY_SEND_STORAGE_KEY);
    return isBusySend(raw) ? raw : DEFAULT_BUSY_SEND;
  } catch {
    return DEFAULT_BUSY_SEND;
  }
}

const store = createStore<BusySend>(load());

export function setBusySend(value: BusySend): void {
  if (value === store.getState()) return;
  try {
    localStorage.setItem(BUSY_SEND_STORAGE_KEY, value);
  } catch {
    // 存储不可用时只是不记住
  }
  store.setState(value);
}

const subscribe = (listener: () => void) => store.subscribe(listener);
const getSnapshot = () => store.getState();

export const useBusySend = (): BusySend =>
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

type KeyEventLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"> & {
  readonly isComposing: boolean;
};

/** 用另一种方式发送(⌘/Ctrl+Shift+Enter):默认插话时排队,默认排队时插话。 */
export function isAltSendEvent(event: KeyEventLike, mac: boolean): boolean {
  if (event.key !== "Enter" || event.isComposing || !event.shiftKey || event.altKey) return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export const altSendLabel = (mac: boolean): string => (mac ? "⌘⇧↵" : "Ctrl+Shift+↵");

/** 这次发送要不要插话:回合在跑且接得住插话时,按偏好决定(`alt` 是反过来的那种)。 */
export function shouldSteer(input: {
  readonly busy: boolean;
  readonly steerable: boolean;
  readonly preference: BusySend;
  readonly alt: boolean;
}): boolean {
  if (!input.busy || !input.steerable) return false;
  return (input.preference === "steer") !== input.alt;
}
