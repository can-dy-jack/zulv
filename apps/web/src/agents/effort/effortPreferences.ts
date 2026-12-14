import type { AgentInfo } from "@zulv/contracts";
import { createStore } from "@zulv/client-runtime/store";
import { useSyncExternalStore } from "react";
import { brandColorOf, brandKeyOf } from "../../icons/providerBrand.ts";
import { normalizeAccent } from "../../theme/accent.ts";
import { EFFORT_VARIANTS, type EffortSliderVariant } from "./types.ts";

export const EFFORT_STYLE_STORAGE_KEY = "zulv.effort.styles";
export const DEFAULT_EFFORT_VARIANT: EffortSliderVariant = "verticalFader";

const VALID_VARIANTS = new Set<string>(EFFORT_VARIANTS.map((item) => item.id));

export type EffortStyleMap = Readonly<Record<string, EffortSliderVariant>>;

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type EffortAccentAgent = Pick<AgentInfo, "id" | "name" | "command" | "color">;

export type EffortAccentSource = "instance" | "brand" | "theme";

export interface EffortAccentResolution {
  /** 解析出的 #rrggbb 主题色;undefined 表示回退到当前 Zulv 主题/自定义强调色 var(--accent)。 */
  readonly color: string | undefined;
  readonly source: EffortAccentSource;
}

/**
 * 部分彩色图标 Provider 在 providerBrand.ts 中仍保持中性灰色徽章(避免影响侧栏黑白徽章样式),
 * 但思考强度控件需要读取其官方品牌主色作为"供应商主题色"优先级。
 */
export const COLOR_ICON_BRAND_COLORS: Readonly<Record<string, string>> = {
  gemini: "#4285f4",
  qwen: "#615ced",
  mistral: "#fa520f",
  minimax: "#e8437f",
  copilot: "#6e40c9",
  codebuddy: "#2563eb",
};

export function isEffortSliderVariant(value: unknown): value is EffortSliderVariant {
  return typeof value === "string" && VALID_VARIANTS.has(value);
}

function readStoredMap(storage: StorageLike | null): EffortStyleMap {
  if (storage === null) return {};
  try {
    const raw = storage.getItem(EFFORT_STYLE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const next: Record<string, EffortSliderVariant> = {};
    for (const [agentId, variant] of Object.entries(parsed)) {
      if (agentId.trim() !== "" && isEffortSliderVariant(variant)) {
        next[agentId] = variant;
      }
    }
    return next;
  } catch {
    return {};
  }
}

function writeStoredMap(storage: StorageLike | null, map: EffortStyleMap): void {
  if (storage === null) return;
  try {
    if (Object.keys(map).length === 0) {
      storage.removeItem(EFFORT_STYLE_STORAGE_KEY);
    } else {
      storage.setItem(EFFORT_STYLE_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // 无痕模式或存储配额已满时忽略持久化失败
  }
}

export interface EffortStyleStore {
  getMap(): EffortStyleMap;
  getStoredVariant(agentId: string | undefined): EffortSliderVariant | null;
  getVariant(agentId: string | undefined): EffortSliderVariant;
  setVariant(agentId: string, variant: EffortSliderVariant | null): void;
  subscribe(listener: () => void): () => void;
  syncFromStorage(): void;
}

export function createEffortStyleStore(storage: StorageLike | null): EffortStyleStore {
  const store = createStore<EffortStyleMap>(readStoredMap(storage));
  return {
    getMap: () => store.getState(),
    getStoredVariant(agentId) {
      if (!agentId) return null;
      return store.getState()[agentId] ?? null;
    },
    getVariant(agentId) {
      if (!agentId) return DEFAULT_EFFORT_VARIANT;
      return store.getState()[agentId] ?? DEFAULT_EFFORT_VARIANT;
    },
    setVariant(agentId, variant) {
      const id = agentId.trim();
      if (id === "") return;
      store.setState((prev) => {
        if (variant === null) {
          if (!(id in prev)) return prev;
          const rest = { ...prev };
          delete rest[id];
          writeStoredMap(storage, rest);
          return rest;
        }
        if (prev[id] === variant) return prev;
        const next: EffortStyleMap = { ...prev, [id]: variant };
        writeStoredMap(storage, next);
        return next;
      });
    },
    subscribe: (listener) => store.subscribe(listener),
    syncFromStorage() {
      const latest = readStoredMap(storage);
      store.setState((prev) => {
        const prevKeys = Object.keys(prev);
        const latestKeys = Object.keys(latest);
        if (
          prevKeys.length === latestKeys.length &&
          prevKeys.every((key) => prev[key] === latest[key])
        ) {
          return prev;
        }
        return latest;
      });
    },
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const defaultEffortStyleStore = createEffortStyleStore(browserStorage());

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === EFFORT_STYLE_STORAGE_KEY) {
      defaultEffortStyleStore.syncFromStorage();
    }
  });
}

export function getStoredAgentEffortVariant(
  agentId: string | undefined,
): EffortSliderVariant | null {
  return defaultEffortStyleStore.getStoredVariant(agentId);
}

export function getAgentEffortVariant(agentId: string | undefined): EffortSliderVariant {
  return defaultEffortStyleStore.getVariant(agentId);
}

export function setAgentEffortVariant(agentId: string, variant: EffortSliderVariant | null): void {
  defaultEffortStyleStore.setVariant(agentId, variant);
}

export function useStoredAgentEffortVariant(
  agentId: string | undefined,
): EffortSliderVariant | null {
  return useSyncExternalStore(
    (listener) => defaultEffortStyleStore.subscribe(listener),
    () => defaultEffortStyleStore.getStoredVariant(agentId),
    () => null,
  );
}

export function useAgentEffortVariant(agentId: string | undefined): EffortSliderVariant {
  return useSyncExternalStore(
    (listener) => defaultEffortStyleStore.subscribe(listener),
    () => defaultEffortStyleStore.getVariant(agentId),
    () => DEFAULT_EFFORT_VARIANT,
  );
}

/**
 * 解析思考强度滑块的颜色，严格按优先级：
 * 1. 多实例颜色 (`agent.color`)
 * 2. 供应商主题色 (`brandColorOf` / `COLOR_ICON_BRAND_COLORS`)
 * 3. Zulv 全局强调色 (返回 `undefined`，由组件自动回退到 `var(--accent)`)
 */
export function resolveEffortAccentInfo(agent?: EffortAccentAgent | null): EffortAccentResolution {
  const rawColor = typeof agent?.color === "string" ? agent.color.trim() : agent?.color;
  const instanceColor = normalizeAccent(rawColor);
  if (instanceColor !== null) {
    return { color: instanceColor, source: "instance" };
  }
  if (agent) {
    const brandKey = brandKeyOf(agent);
    if (brandKey !== null) {
      const brandColor = brandColorOf(brandKey) ?? COLOR_ICON_BRAND_COLORS[brandKey];
      if (brandColor !== undefined) {
        return { color: brandColor, source: "brand" };
      }
    }
  }
  return { color: undefined, source: "theme" };
}

export function resolveEffortAccent(agent?: EffortAccentAgent | null): string | undefined {
  return resolveEffortAccentInfo(agent).color;
}
