import { describe, expect, it } from "vite-plus/test";
import {
  createMarkdownPrefsController,
  DEFAULT_MARKDOWN_PREFERENCE,
  MARKDOWN_PREFERENCE_KEY,
  parseMarkdownPreference,
} from "./markdownPrefs.ts";

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
    },
  };
};

describe("parseMarkdownPreference", () => {
  it("falls back to defaults for anything unexpected", () => {
    expect(parseMarkdownPreference(null)).toEqual(DEFAULT_MARKDOWN_PREFERENCE);
    expect(parseMarkdownPreference("yes")).toEqual(DEFAULT_MARKDOWN_PREFERENCE);
    expect(parseMarkdownPreference({})).toEqual({ lineNumbers: true });
    expect(parseMarkdownPreference({ lineNumbers: "yes" })).toEqual({ lineNumbers: true });
  });

  it("accepts an explicit boolean", () => {
    expect(parseMarkdownPreference({ lineNumbers: false })).toEqual({ lineNumbers: false });
    expect(parseMarkdownPreference({ lineNumbers: true })).toEqual({ lineNumbers: true });
  });
});

describe("markdownPrefsController", () => {
  it("defaults to line numbers on and persists changes", () => {
    const { map, storage } = memoryStorage();
    const controller = createMarkdownPrefsController({ storage });
    expect(controller.store.getState()).toEqual({ lineNumbers: true });

    controller.setLineNumbers(false);
    expect(controller.store.getState()).toEqual({ lineNumbers: false });
    expect(JSON.parse(map.get(MARKDOWN_PREFERENCE_KEY) ?? "")).toEqual({ lineNumbers: false });

    // 重新创建能从存储恢复
    const again = createMarkdownPrefsController({ storage });
    expect(again.store.getState()).toEqual({ lineNumbers: false });
  });

  it("treats corrupted stored data as unset", () => {
    const { map, storage } = memoryStorage();
    map.set(MARKDOWN_PREFERENCE_KEY, "{not json");
    expect(createMarkdownPrefsController({ storage }).store.getState()).toEqual(
      DEFAULT_MARKDOWN_PREFERENCE,
    );
  });

  it("notifies subscribers on change", () => {
    const { storage } = memoryStorage();
    const controller = createMarkdownPrefsController({ storage });
    let calls = 0;
    const unsubscribe = controller.store.subscribe(() => calls++);
    controller.setLineNumbers(false);
    controller.setLineNumbers(false); // 值没变不通知
    expect(calls).toBe(1);
    unsubscribe();
  });
});
