import { describe, expect, it } from "vite-plus/test";
import {
  createShortcutController,
  formatShortcut,
  matchesShortcut,
  normalizeShortcutKeys,
  SHORTCUTS,
  SHORTCUTS_STORAGE_KEY,
  withShortcutHint,
} from "./shortcuts.ts";

const event = (init: Partial<KeyboardEvent>) =>
  ({
    key: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...init,
  }) as KeyboardEvent;

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    raw: map,
  };
}

describe("shortcuts", () => {
  it("matches ⌘ on macOS and Ctrl elsewhere, but not the other platform's modifier", () => {
    expect(matchesShortcut(event({ key: "b", metaKey: true }), "mod+b", true)).toBe(true);
    expect(matchesShortcut(event({ key: "b", ctrlKey: true }), "mod+b", true)).toBe(false);
    expect(matchesShortcut(event({ key: "b", ctrlKey: true }), "mod+b", false)).toBe(true);
    expect(matchesShortcut(event({ key: "b", metaKey: true }), "mod+b", false)).toBe(false);
    expect(matchesShortcut(event({ key: "b", metaKey: true }), "", true)).toBe(false);
  });

  it("requires exactly the declared modifiers", () => {
    expect(matchesShortcut(event({ key: "o", metaKey: true }), "mod+shift+o", true)).toBe(false);
    expect(
      matchesShortcut(event({ key: "O", metaKey: true, shiftKey: true }), "mod+shift+o", true),
    ).toBe(true);
    expect(matchesShortcut(event({ key: "b" }), "mod+b", true)).toBe(false);
    expect(matchesShortcut(event({ key: "b", metaKey: true, altKey: true }), "mod+b", true)).toBe(
      false,
    );
  });

  it("formats for display and omits empty bindings in tooltips", () => {
    expect(formatShortcut("mod+shift+o", true)).toBe("⌘⇧O");
    expect(formatShortcut("mod+shift+o", false)).toBe("Ctrl+Shift+O");
    expect(formatShortcut("mod+,", true)).toBe("⌘,");
    expect(formatShortcut("", true)).toBe("");
    expect(withShortcutHint("Open", "mod+o", true)).toBe("Open (⌘O)");
    expect(withShortcutHint("Open", "", true)).toBe("Open");
  });

  it("validates and normalizes shortcut strings", () => {
    expect(normalizeShortcutKeys("")).toBe("");
    expect(normalizeShortcutKeys("MOD+Shift+K")).toBe("mod+shift+k");
    expect(normalizeShortcutKeys("shift+k")).toBeNull();
    expect(normalizeShortcutKeys("k")).toBeNull();
    expect(normalizeShortcutKeys("mod+escape")).toBeNull();
  });
});

describe("shortcutController", () => {
  it("persists custom overrides, rejects reserved keys, and resolves conflicts", () => {
    const storage = fakeStorage();
    const controller = createShortcutController(storage);

    expect(controller.setShortcut("settings", "mod+c")).toEqual({
      ok: false,
      reason: "reserved",
    });
    expect(controller.setShortcut("settings", "k")).toEqual({
      ok: false,
      reason: "invalid",
    });

    // 冲突校验：⌘K 已被 palette 占用
    expect(controller.setShortcut("settings", "mod+k")).toEqual({
      ok: false,
      reason: "conflict",
      conflictId: "palette",
    });

    // 确认替换后，原占用项解除绑定
    expect(controller.setShortcut("settings", "mod+k", { replaceConflict: true })).toEqual({
      ok: true,
    });
    expect(controller.store.getState().bindings.settings).toBe("mod+k");
    expect(controller.store.getState().bindings.palette).toBe("");

    // 从 storage 恢复后保持一致
    const restored = createShortcutController(storage);
    expect(restored.store.getState().bindings.settings).toBe("mod+k");
    expect(restored.store.getState().bindings.palette).toBe("");

    // 重置 palette 恢复默认 ⌘K 时会自动解绑冲突的 settings
    restored.resetShortcut("palette");
    expect(restored.store.getState().bindings.palette).toBe(SHORTCUTS.palette.keys);
    expect(restored.store.getState().bindings.settings).toBe("");

    // 全部恢复默认
    restored.resetAll();
    expect(restored.store.getState().overrides).toEqual({});
    expect(restored.store.getState().bindings.settings).toBe(SHORTCUTS.settings.keys);
  });

  it("ignores corrupt or reserved entries loaded from storage", () => {
    const storage = fakeStorage({
      [SHORTCUTS_STORAGE_KEY]: JSON.stringify({
        palette: "mod+c",
        settings: "plain-k",
        unknown: "mod+1",
        "toggle-terminal": "mod+shift+j",
      }),
    });
    const controller = createShortcutController(storage);
    expect(controller.store.getState().overrides).toEqual({
      "toggle-terminal": "mod+shift+j",
    });
    expect(controller.store.getState().bindings.palette).toBe(SHORTCUTS.palette.keys);
    expect(controller.store.getState().bindings["toggle-terminal"]).toBe("mod+shift+j");
  });
});
