import { createStore, type Store } from "@zulv/client-runtime/store";
import { useSyncExternalStore } from "react";

export const TOAST_POSITIONS = [
  "top-left",
  "top-center",
  "top-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;

export type ToastPosition = (typeof TOAST_POSITIONS)[number];

export const DEFAULT_TOAST_POSITION: ToastPosition = "top-center";
export const TOAST_PREFERENCE_KEY = "zulv.toast";

export const parseToastPosition = (value: unknown): ToastPosition =>
  TOAST_POSITIONS.find((position) => position === value) ?? DEFAULT_TOAST_POSITION;

export interface ToastPrefs {
  readonly store: Store<ToastPosition>;
  setPosition(value: ToastPosition): void;
}

/** 提示出现的位置,只存在这台设备上。 */
export function createToastPrefs(env: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
}): ToastPrefs {
  let initial = DEFAULT_TOAST_POSITION;
  try {
    const saved = JSON.parse(env.storage.getItem(TOAST_PREFERENCE_KEY) ?? "null") as {
      position?: unknown;
    } | null;
    initial = parseToastPosition(saved?.position);
  } catch {
    // 坏数据当作没设过
  }
  const store = createStore<ToastPosition>(initial);
  return {
    store,
    setPosition(value) {
      try {
        env.storage.setItem(TOAST_PREFERENCE_KEY, JSON.stringify({ position: value }));
      } catch {
        // 存储不可用时只是不记住
      }
      store.setState(value);
    },
  };
}

// 没有 DOM 的环境(单元测试)里模块也会被 import:用内存存储。
const memoryStorage: Pick<Storage, "getItem" | "setItem"> = (() => {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
})();

export const toastPrefs = createToastPrefs({
  storage: typeof window === "undefined" ? memoryStorage : localStorage,
});

const subscribe = (listener: () => void) => toastPrefs.store.subscribe(listener);
const getSnapshot = () => toastPrefs.store.getState();

export function useToastPosition(): ToastPosition {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
