import { describe, expect, it } from "vite-plus/test";
import {
  COLOR_ICON_BRAND_COLORS,
  createEffortStyleStore,
  DEFAULT_EFFORT_VARIANT,
  EFFORT_STYLE_STORAGE_KEY,
  isEffortSliderVariant,
  resolveEffortAccent,
  resolveEffortAccentInfo,
  type StorageLike,
} from "./effortPreferences.ts";

function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  readonly snapshot: () => Record<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
    snapshot: () => Object.fromEntries(data.entries()),
  };
}

describe("effortPreferences", () => {
  it("defaults to verticalFader and validates variant ids", () => {
    expect(DEFAULT_EFFORT_VARIANT).toBe("verticalFader");
    expect(isEffortSliderVariant("verticalFader")).toBe(true);
    expect(isEffortSliderVariant("capsulePill")).toBe(true);
    expect(isEffortSliderVariant("plainList")).toBe(true);
    expect(isEffortSliderVariant("unknownStyle")).toBe(false);
    expect(isEffortSliderVariant(null)).toBe(false);
  });

  it("persists per-provider overrides and falls back to verticalFader when cleared", () => {
    const storage = memoryStorage({
      [EFFORT_STYLE_STORAGE_KEY]: JSON.stringify({
        claude: "capsulePill",
        invalidKey: "notARealVariant",
      }),
    });
    const store = createEffortStyleStore(storage);

    expect(store.getVariant("claude")).toBe("capsulePill");
    expect(store.getStoredVariant("claude")).toBe("capsulePill");
    expect(store.getVariant("codex")).toBe("verticalFader");
    expect(store.getStoredVariant("codex")).toBeNull();
    expect(store.getStoredVariant("invalidKey")).toBeNull();

    store.setVariant("codex", "vernierDial");
    expect(store.getVariant("codex")).toBe("vernierDial");
    expect(JSON.parse(storage.snapshot()[EFFORT_STYLE_STORAGE_KEY] ?? "{}")).toEqual({
      claude: "capsulePill",
      codex: "vernierDial",
    });

    // 清除为默认样式后移出存储键
    store.setVariant("claude", null);
    expect(store.getStoredVariant("claude")).toBeNull();
    expect(store.getVariant("claude")).toBe("verticalFader");
  });

  it("resolves effort accent by priority: instance color > provider brand color > zulv theme accent", () => {
    // 1. 多实例色最高优先级（覆盖供应商色）
    expect(
      resolveEffortAccentInfo({
        id: "claude-work",
        name: "Claude Work",
        command: ["claude"],
        color: "#0ea5e9",
      }),
    ).toEqual({ color: "#0ea5e9", source: "instance" });
    expect(
      resolveEffortAccent({
        id: "codex-alt",
        name: "Codex Alt",
        command: ["codex"],
        color: "  #f43f5e  ",
      }),
    ).toBe("#f43f5e");

    // 2. 无实例色时走供应商主题色（品牌色表 + 彩色图标品牌表）
    expect(
      resolveEffortAccentInfo({
        id: "claude",
        name: "Claude",
        command: ["claude"],
      }),
    ).toEqual({ color: "#d97757", source: "brand" });
    expect(
      resolveEffortAccentInfo({
        id: "gemini",
        name: "Gemini",
        command: ["gemini"],
      }),
    ).toEqual({ color: COLOR_ICON_BRAND_COLORS.gemini, source: "brand" });
    expect(
      resolveEffortAccentInfo({
        id: "kiro",
        name: "Kiro",
        command: ["kiro-cli"],
      }),
    ).toEqual({ color: "#9046ff", source: "brand" });

    // 3. 无实例色且无品牌主色时回退到 Zulv 主题/自定义强调色 (undefined -> var(--accent))
    expect(
      resolveEffortAccentInfo({
        id: "codex",
        name: "Codex",
        command: ["codex"],
      }),
    ).toEqual({ color: undefined, source: "theme" });
    expect(resolveEffortAccentInfo(undefined)).toEqual({ color: undefined, source: "theme" });
  });
});
