import { useSyncExternalStore } from "react";
import { createStore, type Store } from "@zulv/client-runtime/store";
import type { LinkPreference } from "./linkRouting.ts";

/** 内置浏览器的本机偏好(每台设备自己决定),存在 `zulv.browser`。 */
export interface BrowserPreference {
  /** 对话和终端里的链接在哪儿打开:auto = 本机/局域网地址在内置浏览器、公网地址在系统浏览器。 */
  readonly links: LinkPreference;
  /** 线程里检测到新的本机服务时直接开一个浏览器标签页(默认关:只在右上角提示一下)。 */
  readonly autoOpen: boolean;
}

export const BROWSER_PREFERENCE_KEY = "zulv.browser";
export const DEFAULT_BROWSER_PREFERENCE: BrowserPreference = { links: "auto", autoOpen: false };

export function parseBrowserPreference(value: unknown): BrowserPreference {
  if (typeof value !== "object" || value === null) return DEFAULT_BROWSER_PREFERENCE;
  const { links, autoOpen } = value as { links?: unknown; autoOpen?: unknown };
  return {
    links: links === "internal" || links === "external" ? links : "auto",
    autoOpen: autoOpen === true,
  };
}

export interface BrowserPrefsController {
  readonly store: Store<BrowserPreference>;
  setLinks(value: LinkPreference): void;
  setAutoOpen(value: boolean): void;
}

export function createBrowserPrefsController(env: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
}): BrowserPrefsController {
  let initial = DEFAULT_BROWSER_PREFERENCE;
  try {
    initial = parseBrowserPreference(
      JSON.parse(env.storage.getItem(BROWSER_PREFERENCE_KEY) ?? "null"),
    );
  } catch {
    // 坏数据当作没设过
  }
  const store = createStore<BrowserPreference>(initial);
  const update = (patch: Partial<BrowserPreference>) => {
    const next = { ...store.getState(), ...patch };
    try {
      env.storage.setItem(BROWSER_PREFERENCE_KEY, JSON.stringify(next));
    } catch {
      // 存储不可用时只是不记住
    }
    store.setState(next);
  };
  return {
    store,
    setLinks: (links) => update({ links }),
    setAutoOpen: (autoOpen) => update({ autoOpen }),
  };
}

// 没有 DOM 的环境(单元测试)里组件模块也会被 import:用内存存储
const memoryStorage: Pick<Storage, "getItem" | "setItem"> = (() => {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
})();

export const browserPrefsController = createBrowserPrefsController({
  storage: typeof window === "undefined" ? memoryStorage : localStorage,
});

const subscribe = (listener: () => void) => browserPrefsController.store.subscribe(listener);
const getSnapshot = () => browserPrefsController.store.getState();

export function useBrowserPrefs(): BrowserPreference {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
