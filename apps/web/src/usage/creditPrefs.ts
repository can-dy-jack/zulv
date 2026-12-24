import { useSyncExternalStore } from "react";

/** 用量页的总金额要不要加上点数折算的那部分(按设备记,默认加)。 */
const KEY = "zulv.usage.includeCredits";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "false";
  } catch {
    return true;
  }
}

let current = typeof localStorage === "undefined" ? true : read();

export function setIncludeCredits(include: boolean): void {
  current = include;
  try {
    localStorage.setItem(KEY, include ? "true" : "false");
  } catch {
    // 存不下(隐私模式)就只在这一次页面里生效
  }
  for (const listener of listeners) listener();
}

export function useIncludeCredits(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
