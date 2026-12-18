import { createStore, type Store } from "@zulv/client-runtime/store";
import { isShortcutId, parseChord, SHORTCUTS, type ShortcutId } from "@zulv/shared/shortcuts";
import { useSyncExternalStore } from "react";

// 快捷键表本身在 @zulv/shared/shortcuts(桌面菜单也读它),这里放网页侧的匹配、显示与自定义覆盖存储。
export { isShortcutId, parseChord, SHORTCUTS, type ShortcutId } from "@zulv/shared/shortcuts";

export const SHORTCUTS_STORAGE_KEY = "zulv.shortcuts";

export type ShortcutOverrides = Readonly<Partial<Record<ShortcutId, string>>>;
export type ShortcutBindings = Readonly<Record<ShortcutId, string>>;

export interface ShortcutState {
  readonly overrides: ShortcutOverrides;
  readonly bindings: ShortcutBindings;
}

export type SetShortcutResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "invalid" | "reserved" }
  | { readonly ok: false; readonly reason: "conflict"; readonly conflictId: ShortcutId };

/** 保留给系统剪贴板、撤销与窗口生命周期的组合键，避免误绑导致无法复制/粘贴/关闭窗口。 */
export const RESERVED_SHORTCUT_CHORDS: ReadonlySet<string> = new Set([
  "mod+c",
  "mod+v",
  "mod+x",
  "mod+a",
  "mod+z",
  "mod+q",
  "mod+w",
]);

const DISALLOWED_KEYS: ReadonlySet<string> = new Set([
  "",
  "meta",
  "control",
  "shift",
  "alt",
  "capslock",
  "escape",
  "tab",
  "dead",
  "unidentified",
  "process",
]);

export const isMacPlatform = () =>
  typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform);

type KeyEventLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

export function matchesShortcut(event: KeyEventLike, keys: string, mac: boolean): boolean {
  if (keys === "") return false;
  const chord = parseChord(keys);
  const mod = mac ? event.metaKey : event.ctrlKey;
  // 另一个平台的修饰键不应误触发(macOS 上 Ctrl+K 不等于 ⌘K)
  if ((mac ? event.ctrlKey : event.metaKey) || event.altKey) return false;
  return (
    mod === chord.mod && event.shiftKey === chord.shift && event.key.toLowerCase() === chord.key
  );
}

export function formatShortcut(keys: string, mac: boolean): string {
  if (keys === "") return "";
  const chord = parseChord(keys);
  const key =
    chord.key === "enter"
      ? mac
        ? "↵"
        : "Enter"
      : chord.key.length === 1
        ? chord.key.toUpperCase()
        : chord.key;
  return mac
    ? `${chord.mod ? "⌘" : ""}${chord.shift ? "⇧" : ""}${key}`
    : [chord.mod ? "Ctrl" : null, chord.shift ? "Shift" : null, key].filter(Boolean).join("+");
}

/** 拼接提示文案与快捷键；未绑定时只返回原标签，不出现空括号。 */
export function withShortcutHint(label: string, keys: string, mac: boolean): string {
  const formatted = formatShortcut(keys, mac);
  return formatted === "" ? label : `${label} (${formatted})`;
}

/**
 * 校验并归一化全局快捷键串：
 * - 空串 `""` 表示解除绑定；
 * - 非空时必须包含 `mod`（⌘ / Ctrl），避免普通打字误触发全局命令。
 */
export function normalizeShortcutKeys(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return "";
  const chord = parseChord(trimmed);
  if (!chord.mod || DISALLOWED_KEYS.has(chord.key)) return null;
  return ["mod", chord.shift ? "shift" : null, chord.key].filter(Boolean).join("+");
}

export function isReservedShortcut(keys: string): boolean {
  return RESERVED_SHORTCUT_CHORDS.has(keys);
}

function buildBindings(overrides: ShortcutOverrides): ShortcutBindings {
  const bindings = {} as Record<ShortcutId, string>;
  for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
    const custom = overrides[id];
    bindings[id] = custom === undefined ? SHORTCUTS[id].keys : custom;
  }
  return bindings;
}

function findConflict(id: ShortcutId, keys: string, bindings: ShortcutBindings): ShortcutId | null {
  if (keys === "") return null;
  for (const otherId of Object.keys(SHORTCUTS) as ShortcutId[]) {
    if (otherId !== id && bindings[otherId] === keys) return otherId;
  }
  return null;
}

export interface ShortcutController {
  readonly store: Store<ShortcutState>;
  setShortcut(
    id: ShortcutId,
    keys: string,
    options?: { readonly replaceConflict?: boolean },
  ): SetShortcutResult;
  resetShortcut(id: ShortcutId): void;
  resetAll(): void;
}

export function createShortcutController(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): ShortcutController {
  function loadOverrides(): ShortcutOverrides {
    if (storage === null) return {};
    try {
      const raw = storage.getItem(SHORTCUTS_STORAGE_KEY);
      if (raw === null) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null) return {};
      const overrides: Partial<Record<ShortcutId, string>> = {};
      const used = new Set<string>();
      for (const [id, value] of Object.entries(parsed)) {
        if (!isShortcutId(id)) continue;
        const normalized = normalizeShortcutKeys(value);
        if (normalized === null || isReservedShortcut(normalized)) continue;
        if (normalized === SHORTCUTS[id].keys) continue;
        if (normalized !== "" && used.has(normalized)) continue;
        if (normalized !== "") used.add(normalized);
        overrides[id] = normalized;
      }
      // 二次去重：避免某个覆盖值撞上另一个仍使用默认值的命令
      const bindings = buildBindings(overrides);
      const seen = new Set<string>();
      for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
        const current = bindings[id];
        if (current === "") continue;
        if (seen.has(current)) delete overrides[id];
        else seen.add(current);
      }
      return overrides;
    } catch {
      return {};
    }
  }

  const initialOverrides = loadOverrides();
  const store = createStore<ShortcutState>({
    overrides: initialOverrides,
    bindings: buildBindings(initialOverrides),
  });

  function commit(nextOverrides: Partial<Record<ShortcutId, string>>): void {
    const clean: Partial<Record<ShortcutId, string>> = {};
    for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
      const value = nextOverrides[id];
      if (value !== undefined && value !== SHORTCUTS[id].keys) clean[id] = value;
    }
    try {
      storage?.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // 存储不可用时仅在内存生效
    }
    store.setState({ overrides: clean, bindings: buildBindings(clean) });
  }

  return {
    store,
    setShortcut(id, keys, options) {
      const normalized = normalizeShortcutKeys(keys);
      if (normalized === null) return { ok: false, reason: "invalid" };
      if (normalized !== "" && isReservedShortcut(normalized))
        return { ok: false, reason: "reserved" };

      const state = store.getState();
      if (state.bindings[id] === normalized) return { ok: true };

      const conflictId = findConflict(id, normalized, state.bindings);
      if (conflictId !== null && options?.replaceConflict !== true) {
        return { ok: false, reason: "conflict", conflictId };
      }

      const next: Partial<Record<ShortcutId, string>> = { ...state.overrides };
      if (conflictId !== null) next[conflictId] = "";
      if (normalized === SHORTCUTS[id].keys) delete next[id];
      else next[id] = normalized;
      commit(next);
      return { ok: true };
    },
    resetShortcut(id) {
      const state = store.getState();
      const defaultKeys = SHORTCUTS[id].keys;
      const next: Partial<Record<ShortcutId, string>> = { ...state.overrides };
      const conflictId = findConflict(id, defaultKeys, state.bindings);
      if (conflictId !== null) next[conflictId] = "";
      delete next[id];
      commit(next);
    },
    resetAll() {
      commit({});
    },
  };
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const shortcutController = createShortcutController(defaultStorage());

const subscribe = (listener: () => void) => shortcutController.store.subscribe(listener);
const getSnapshot = () => shortcutController.store.getState();

export function useShortcuts(): ShortcutState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 供非 React 监听（如全局 keydown）读取当前生效的快捷键。 */
export function getShortcutKeys(id: ShortcutId): string {
  return shortcutController.store.getState().bindings[id];
}
