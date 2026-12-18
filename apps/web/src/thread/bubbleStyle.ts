import { useSyncExternalStore } from "react";
import { createStore, type Store } from "@zulv/client-runtime/store";

export const BUBBLE_STYLES = [
  "classic-tail",
  "soft-squircle",
  "accent-tint",
  "accent-solid",
  "aurora-rim",
  "paper-fold",
  "outline-wire",
] as const;

export type BubbleStyle = (typeof BUBBLE_STYLES)[number];

export const DEFAULT_BUBBLE_STYLE: BubbleStyle = "classic-tail";

export const BUBBLE_STYLE_KEY = "zulv.bubble-style";

const bubbleStyleSet: ReadonlySet<string> = new Set(BUBBLE_STYLES);

export const isBubbleStyle = (value: unknown): value is BubbleStyle =>
  typeof value === "string" && bubbleStyleSet.has(value);

/** 解析存过的气泡样式偏好;坏数据或未知样式回退默认(classic-tail)。 */
export function parseBubbleStyle(value: unknown): BubbleStyle {
  if (isBubbleStyle(value)) return value;
  if (typeof value === "object" && value !== null) {
    const raw = (value as { style?: unknown }).style;
    if (isBubbleStyle(raw)) return raw;
  }
  return DEFAULT_BUBBLE_STYLE;
}

export interface BubbleStyleController {
  readonly store: Store<BubbleStyle>;
  setStyle(style: BubbleStyle): void;
}

export function createBubbleStyleController(env: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
}): BubbleStyleController {
  let initial = DEFAULT_BUBBLE_STYLE;
  try {
    initial = parseBubbleStyle(JSON.parse(env.storage.getItem(BUBBLE_STYLE_KEY) ?? "null"));
  } catch {
    // 坏数据当作没设过
  }
  const store = createStore<BubbleStyle>(initial);
  return {
    store,
    setStyle(style) {
      const next = isBubbleStyle(style) ? style : DEFAULT_BUBBLE_STYLE;
      if (next === store.getState()) return;
      try {
        env.storage.setItem(BUBBLE_STYLE_KEY, JSON.stringify({ style: next }));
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

export const bubbleStyleController = createBubbleStyleController({
  storage: typeof window === "undefined" ? memoryStorage : localStorage,
});

const subscribe = (listener: () => void) => bubbleStyleController.store.subscribe(listener);
const getSnapshot = () => bubbleStyleController.store.getState();

export function useBubbleStyle(): BubbleStyle {
  // 第三个参数是服务端渲染(测试里的 renderToStaticMarkup)用的快照
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
