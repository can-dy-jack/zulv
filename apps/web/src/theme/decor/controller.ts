import { useSyncExternalStore } from "react";
import { createStore, type Store } from "@zulv/client-runtime/store";
import { DECOR_PRESETS, NO_DECOR } from "./presets.ts";
import type { DecorDefinition, DecorPresetId } from "./types.ts";

export const DECOR_KEY = "zulv.decor";

/** 当前选的装饰预设 id;`none` 是不装饰(默认)。 */
export type DecorSelection = DecorPresetId | typeof NO_DECOR;

/** 解析存过的偏好;坏数据或已经不存在的预设回退成不装饰。 */
export function parseDecor(value: unknown): DecorSelection {
  const id = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : value;
  return DECOR_PRESETS.find((preset) => preset.id === id)?.id ?? NO_DECOR;
}

export function decorOf(selection: DecorSelection): DecorDefinition | undefined {
  return DECOR_PRESETS.find((preset) => preset.id === selection)?.decor;
}

export interface DecorController {
  readonly store: Store<DecorSelection>;
  setDecor(id: DecorSelection): void;
}

export function createDecorController(env: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
}): DecorController {
  let initial: DecorSelection = NO_DECOR;
  try {
    initial = parseDecor(JSON.parse(env.storage.getItem(DECOR_KEY) ?? "null"));
  } catch {
    // 坏数据当作没设过
  }
  const store = createStore<DecorSelection>(initial);
  return {
    store,
    setDecor(id) {
      const next = parseDecor(id);
      if (next === store.getState()) return;
      try {
        env.storage.setItem(DECOR_KEY, JSON.stringify({ id: next }));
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

export const decorController = createDecorController({
  storage: typeof window === "undefined" ? memoryStorage : localStorage,
});

const subscribe = (listener: () => void) => decorController.store.subscribe(listener);
const getSnapshot = () => decorController.store.getState();

export function useDecorSelection(): DecorSelection {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 当前生效的装饰定义;没选(或选的预设没了)就是 undefined。 */
export function useDecor(): DecorDefinition | undefined {
  return decorOf(useDecorSelection());
}
