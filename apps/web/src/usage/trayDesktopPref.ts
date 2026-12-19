import { createStore } from "@zulv/client-runtime/store";
import { TRAY_ENABLED_STORAGE_KEY, TRAY_STATE_EVENT, trayActionUrl } from "@zulv/shared/tray";
import { useSyncExternalStore } from "react";

/** 只有 macOS 桌面壳（Electron）支持顶部菜单栏图标；浏览器端与 Windows/Linux 不展示该设置项。 */
export function isMacDesktop(
  userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent,
): boolean {
  return /Electron\//.test(userAgent) && /Macintosh/.test(userAgent);
}

export function parseTrayEnabled(raw: string | null): boolean {
  if (raw === "false") return false;
  if (raw === "true") return true;
  return true;
}

function readStoredEnabled(): boolean {
  if (typeof localStorage === "undefined") return true;
  try {
    return parseTrayEnabled(localStorage.getItem(TRAY_ENABLED_STORAGE_KEY));
  } catch {
    return true;
  }
}

function writeStoredEnabled(enabled: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(TRAY_ENABLED_STORAGE_KEY, String(enabled));
  } catch {
    // 忽略存储异常
  }
}

const store = createStore<boolean>(readStoredEnabled());

if (typeof window !== "undefined") {
  window.addEventListener(TRAY_STATE_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<{ enabled?: unknown }>).detail;
    if (typeof detail?.enabled !== "boolean") return;
    writeStoredEnabled(detail.enabled);
    store.setState(detail.enabled);
  });
}

export function useMenuBarIconEnabled(): boolean {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

export function setMenuBarIconEnabled(enabled: boolean): void {
  writeStoredEnabled(enabled);
  store.setState(enabled);
  if (typeof window !== "undefined") {
    window.open(trayActionUrl(enabled ? "show-icon" : "hide-icon"), "_blank");
  }
}
