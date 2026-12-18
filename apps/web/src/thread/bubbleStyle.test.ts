import { describe, expect, it } from "vite-plus/test";
import {
  BUBBLE_STYLE_KEY,
  BUBBLE_STYLES,
  createBubbleStyleController,
  DEFAULT_BUBBLE_STYLE,
  parseBubbleStyle,
} from "./bubbleStyle.ts";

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

describe("parseBubbleStyle", () => {
  it("falls back to default for unexpected or unknown values", () => {
    expect(parseBubbleStyle(null)).toBe(DEFAULT_BUBBLE_STYLE);
    expect(parseBubbleStyle(undefined)).toBe(DEFAULT_BUBBLE_STYLE);
    expect(parseBubbleStyle("unknown-style")).toBe(DEFAULT_BUBBLE_STYLE);
    expect(parseBubbleStyle({})).toBe(DEFAULT_BUBBLE_STYLE);
    expect(parseBubbleStyle({ style: "frosted-glass" })).toBe(DEFAULT_BUBBLE_STYLE);
  });

  it("accepts every registered bubble style in object or string form", () => {
    for (const style of BUBBLE_STYLES) {
      expect(parseBubbleStyle(style)).toBe(style);
      expect(parseBubbleStyle({ style })).toBe(style);
    }
  });
});

describe("bubbleStyleController", () => {
  it("defaults to classic-tail and persists changes", () => {
    const { map, storage } = memoryStorage();
    const controller = createBubbleStyleController({ storage });
    expect(controller.store.getState()).toBe("classic-tail");

    controller.setStyle("aurora-rim");
    expect(controller.store.getState()).toBe("aurora-rim");
    expect(JSON.parse(map.get(BUBBLE_STYLE_KEY) ?? "")).toEqual({ style: "aurora-rim" });

    // 重新创建能从存储恢复
    const again = createBubbleStyleController({ storage });
    expect(again.store.getState()).toBe("aurora-rim");
  });

  it("treats corrupted stored data as unset", () => {
    const { map, storage } = memoryStorage();
    map.set(BUBBLE_STYLE_KEY, "{not json");
    expect(createBubbleStyleController({ storage }).store.getState()).toBe(DEFAULT_BUBBLE_STYLE);
  });

  it("notifies subscribers only when the style changes", () => {
    const { storage } = memoryStorage();
    const controller = createBubbleStyleController({ storage });
    let calls = 0;
    const unsubscribe = controller.store.subscribe(() => calls++);
    controller.setStyle("paper-fold");
    controller.setStyle("paper-fold");
    expect(calls).toBe(1);
    unsubscribe();
  });
});
