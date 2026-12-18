import { createStore, type Store } from "@zulv/client-runtime/store";
import { ACCENT_TOKENS, deriveAccentTokens, normalizeAccent } from "./accent.ts";
import { deriveTheme, parseThemeInput, themeToCss, ThemeInputError } from "./derive.ts";
import { BUILTIN_THEMES, DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME } from "./themes.ts";
import type { ColorScheme, ThemeDefinition, ThemeInput } from "./tokens.ts";

export type ThemeMode = "system" | "light" | "dark";

export interface ThemePreference {
  readonly mode: ThemeMode;
  /** 浅色槽 / 深色槽各自选哪个主题;mode 决定当前用哪个槽。 */
  readonly light: string;
  readonly dark: string;
  /** 每个主题各自的强调色(主题 id → #rrggbb);没有的主题用它自带的颜色。 */
  readonly accents: Readonly<Partial<Record<string, string>>>;
}

export interface ThemeState {
  readonly preference: ThemePreference;
  readonly themes: readonly ThemeDefinition[];
  readonly resolved: ThemeDefinition;
}

export interface ThemeEnv {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly document: Document;
  /** `(prefers-color-scheme: dark)` */
  readonly media: Pick<MediaQueryList, "matches" | "addEventListener">;
}

export const PREFERENCE_KEY = "zulv.theme";
export const CUSTOM_THEMES_KEY = "zulv.theme.custom";
/** 首帧防闪烁:public/theme-boot.js 在样式加载前读它。 */
export const BOOT_KEY = "zulv.theme.boot";
const STYLE_ELEMENT_ID = "zulv-themes";

const DEFAULT_PREFERENCE: ThemePreference = {
  mode: "system",
  light: DEFAULT_LIGHT_THEME,
  dark: DEFAULT_DARK_THEME,
  accents: {},
};

function readJson(storage: ThemeEnv["storage"], key: string): unknown {
  try {
    const raw = storage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function writeJson(storage: ThemeEnv["storage"], key: string, value: unknown): void {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用(隐私模式、配额)时只是不记住选择,不影响使用
  }
}

export interface ThemeController {
  readonly store: Store<ThemeState>;
  setMode(mode: ThemeMode): void;
  setTheme(scheme: ColorScheme, id: string): void;
  /** 设置当前主题的强调色(#rrggbb);null 恢复该主题自带的。非法值忽略。 */
  setAccent(accent: string | null): void;
  /** 导入自定义主题(会校验);同 id 会覆盖。内置主题不能被覆盖。 */
  importTheme(value: unknown): ThemeDefinition;
  removeTheme(id: string): void;
}

export function createThemeController(env: ThemeEnv): ThemeController {
  const builtinIds = new Set(BUILTIN_THEMES.map((theme) => theme.id));
  const baseFor = (scheme: ColorScheme) =>
    BUILTIN_THEMES.find(
      (theme) => theme.id === (scheme === "dark" ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME),
    )!;

  let custom: ThemeInput[] = [];
  const loaded = readJson(env.storage, CUSTOM_THEMES_KEY);
  if (Array.isArray(loaded))
    for (const item of loaded) {
      try {
        custom.push(parseThemeInput(item));
      } catch {
        // 坏掉的自定义主题直接丢弃
      }
    }

  const allThemes = (): ThemeDefinition[] => [
    ...BUILTIN_THEMES,
    ...custom
      .filter((input) => !builtinIds.has(input.id))
      .map((input) => deriveTheme(baseFor(input.colorScheme), input)),
  ];

  function sanitize(value: unknown, themes: readonly ThemeDefinition[]): ThemePreference {
    const raw = (typeof value === "object" && value !== null ? value : {}) as Record<
      string,
      unknown
    >;
    const pick = (id: unknown, scheme: ColorScheme, fallback: string) =>
      themes.some((theme) => theme.id === id && theme.colorScheme === scheme)
        ? (id as string)
        : fallback;
    const light = pick(raw.light, "light", DEFAULT_PREFERENCE.light);
    const dark = pick(raw.dark, "dark", DEFAULT_PREFERENCE.dark);
    return {
      mode: raw.mode === "light" || raw.mode === "dark" ? raw.mode : "system",
      light,
      dark,
      accents: sanitizeAccents(raw, themes, [light, dark]),
    };
  }

  /** 旧版只有一个全局强调色:迁移到当前选中的浅色、深色主题上,其他主题不受影响。 */
  function sanitizeAccents(
    raw: Record<string, unknown>,
    themes: readonly ThemeDefinition[],
    selected: readonly string[],
  ): Readonly<Partial<Record<string, string>>> {
    const accents: Partial<Record<string, string>> = {};
    if (typeof raw.accents === "object" && raw.accents !== null) {
      const known = new Set(themes.map((theme) => theme.id));
      for (const [id, color] of Object.entries(raw.accents)) {
        const accent = normalizeAccent(color);
        if (accent !== null && known.has(id)) accents[id] = accent;
      }
      return accents;
    }
    const legacy = normalizeAccent(raw.accent);
    if (legacy !== null) for (const id of selected) accents[id] = legacy;
    return accents;
  }

  function compute(preference: ThemePreference): ThemeState {
    const themes = allThemes();
    const scheme: ColorScheme =
      preference.mode === "system" ? (env.media.matches ? "dark" : "light") : preference.mode;
    const id = scheme === "dark" ? preference.dark : preference.light;
    const theme = themes.find((item) => item.id === id) ?? baseFor(scheme);
    const accent = preference.accents[theme.id] ?? null;
    const resolved =
      accent === null
        ? theme
        : {
            ...theme,
            tokens: {
              ...theme.tokens,
              ...deriveAccentTokens(accent, theme.colorScheme),
            },
          };
    return { preference, themes, resolved };
  }

  const initialThemes = allThemes();
  const store = createStore<ThemeState>(
    compute(sanitize(readJson(env.storage, PREFERENCE_KEY), initialThemes)),
  );

  function apply(state: ThemeState): void {
    const { document } = env;
    let style = document.getElementById(STYLE_ELEMENT_ID);
    if (style === null) {
      style = document.createElement("style");
      style.id = STYLE_ELEMENT_ID;
      document.head.appendChild(style);
    }
    const css = state.themes.map(themeToCss).join("\n");
    if (style.textContent !== css) style.textContent = css;
    const root = document.documentElement;
    root.dataset.theme = state.resolved.id;
    root.dataset.colorScheme = state.resolved.colorScheme;
    root.style.removeProperty("background");
    root.style.removeProperty("color-scheme");
    // 当前主题有自定义强调色时,以内联自定义属性覆盖主题规则里的同名 token
    const accent = state.preference.accents[state.resolved.id] ?? null;
    for (const name of ACCENT_TOKENS)
      if (accent === null) root.style.removeProperty(`--${name}`);
      else root.style.setProperty(`--${name}`, state.resolved.tokens[name]);
    writeJson(env.storage, BOOT_KEY, {
      scheme: state.resolved.colorScheme,
      bg: state.resolved.tokens["bg-app"],
    });
  }

  store.subscribe(() => apply(store.getState()));
  apply(store.getState());

  env.media.addEventListener("change", () => {
    const { preference } = store.getState();
    if (preference.mode === "system") store.setState(compute(preference));
  });

  const update = (preference: ThemePreference) => {
    writeJson(env.storage, PREFERENCE_KEY, preference);
    store.setState(compute(preference));
  };

  return {
    store,
    setMode: (mode) => update({ ...store.getState().preference, mode }),
    setTheme: (scheme, id) => {
      const state = store.getState();
      if (!state.themes.some((theme) => theme.id === id && theme.colorScheme === scheme)) return;
      update({ ...state.preference, [scheme]: id });
    },
    setAccent: (accent) => {
      const state = store.getState();
      const next = accent === null ? null : normalizeAccent(accent);
      if (accent !== null && next === null) return;
      const accents = { ...state.preference.accents };
      if (next === null) delete accents[state.resolved.id];
      else accents[state.resolved.id] = next;
      update({ ...state.preference, accents });
    },
    importTheme(value) {
      const input = parseThemeInput(value);
      if (builtinIds.has(input.id))
        throw new ThemeInputError("theme.errors.builtin", { id: input.id });
      custom = [...custom.filter((item) => item.id !== input.id), input];
      writeJson(env.storage, CUSTOM_THEMES_KEY, custom);
      update(store.getState().preference);
      return store.getState().themes.find((theme) => theme.id === input.id)!;
    },
    removeTheme(id) {
      if (!custom.some((item) => item.id === id)) return;
      custom = custom.filter((item) => item.id !== id);
      writeJson(env.storage, CUSTOM_THEMES_KEY, custom);
      update(sanitize(store.getState().preference, allThemes()));
    },
  };
}
