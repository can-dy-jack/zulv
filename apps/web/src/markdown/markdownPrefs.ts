import { useSyncExternalStore } from "react";
import { createStore, type Store } from "@zulv/client-runtime/store";

export interface MarkdownPreference {
  /** 代码块是否显示行号,默认开启。 */
  readonly lineNumbers: boolean;
}

export const MARKDOWN_PREFERENCE_KEY = "zulv.markdown";

export const DEFAULT_MARKDOWN_PREFERENCE: MarkdownPreference = { lineNumbers: true };

/** 解析存过的偏好;坏数据回退默认(行号默认开启)。 */
export function parseMarkdownPreference(value: unknown): MarkdownPreference {
  if (typeof value !== "object" || value === null) return DEFAULT_MARKDOWN_PREFERENCE;
  const raw = (value as { lineNumbers?: unknown }).lineNumbers;
  return {
    lineNumbers: typeof raw === "boolean" ? raw : DEFAULT_MARKDOWN_PREFERENCE.lineNumbers,
  };
}

export interface MarkdownPrefsController {
  readonly store: Store<MarkdownPreference>;
  setLineNumbers(value: boolean): void;
}

export function createMarkdownPrefsController(env: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
}): MarkdownPrefsController {
  let initial = DEFAULT_MARKDOWN_PREFERENCE;
  try {
    initial = parseMarkdownPreference(
      JSON.parse(env.storage.getItem(MARKDOWN_PREFERENCE_KEY) ?? "null"),
    );
  } catch {
    // 坏数据当作没设过
  }
  const store = createStore<MarkdownPreference>(initial);
  return {
    store,
    setLineNumbers(value) {
      if (value === store.getState().lineNumbers) return;
      const next: MarkdownPreference = { lineNumbers: value };
      try {
        env.storage.setItem(MARKDOWN_PREFERENCE_KEY, JSON.stringify(next));
      } catch {
        // 存储不可用时只是不记住
      }
      store.setState(next);
    },
  };
}

// 没有 DOM 的环境(单元测试)里组件模块也会被 import:用内存存储,固定默认偏好。
const memoryStorage: Pick<Storage, "getItem" | "setItem"> = (() => {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
})();

export const markdownPrefsController = createMarkdownPrefsController({
  storage: typeof window === "undefined" ? memoryStorage : localStorage,
});

const subscribe = (listener: () => void) => markdownPrefsController.store.subscribe(listener);
const getSnapshot = () => markdownPrefsController.store.getState();

export function useMarkdownPrefs(): MarkdownPreference {
  // 第三个参数是服务端渲染(测试里的 renderToStaticMarkup)用的快照
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
