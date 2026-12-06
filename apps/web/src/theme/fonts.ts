import { createStore, type Store } from "@zulv/client-runtime/store";

export interface FontPreference {
  /** 界面字体:逗号分隔的字体名;空串表示用默认。 */
  readonly sans: string;
  /** 代码/终端字体,同上。 */
  readonly code: string;
}

export interface FontEnv {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly document: Document;
}

export const FONT_PREFERENCE_KEY = "zulv.fonts";

const DEFAULT_PREFERENCE: FontPreference = { sans: "", code: "" };
const MAX_FAMILIES = 8;
const GENERIC = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
]);

/** 用户输入 → 字体名列表。值最终会写进 CSS,所以去掉引号、分号、括号等能逃出声明的字符。 */
export function parseFontFamilies(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((name) => name.replace(/["'`\\;{}()<>\p{Cc}]/gu, "").trim())
    .filter((name) => name !== "")
    .slice(0, MAX_FAMILIES);
}

/** 规范化成存进偏好里的字符串。 */
export const normalizeFonts = (value: unknown): string => parseFontFamilies(value).join(", ");

/** 字体名 → CSS 列表(带名字的加引号,通用族名原样),再接上默认字体栈作后备。 */
export function cssFontStack(value: string, fallback: string): string {
  const families = parseFontFamilies(value).map((name) =>
    GENERIC.has(name.toLowerCase()) ? name.toLowerCase() : `"${name}"`,
  );
  return [...families, fallback].join(", ");
}

export interface FontController {
  readonly store: Store<FontPreference>;
  setSans(value: string): void;
  setCode(value: string): void;
}

export function createFontController(env: FontEnv): FontController {
  let initial = DEFAULT_PREFERENCE;
  try {
    const raw = env.storage.getItem(FONT_PREFERENCE_KEY);
    const parsed = (raw === null ? null : JSON.parse(raw)) as Partial<FontPreference> | null;
    initial = { sans: normalizeFonts(parsed?.sans), code: normalizeFonts(parsed?.code) };
  } catch {
    // 坏数据当作没设过
  }
  const store = createStore<FontPreference>(initial);

  function apply(preference: FontPreference): void {
    const root = env.document.documentElement;
    const slots = [
      ["--font-sans-custom", preference.sans, "var(--font-sans-default)"],
      ["--font-mono-custom", preference.code, "var(--font-mono-default)"],
    ] as const;
    for (const [name, value, fallback] of slots)
      if (value === "") root.style.removeProperty(name);
      else root.style.setProperty(name, cssFontStack(value, fallback));
  }

  store.subscribe(() => apply(store.getState()));
  apply(initial);

  const update = (next: FontPreference) => {
    if (next.sans === store.getState().sans && next.code === store.getState().code) return;
    try {
      env.storage.setItem(FONT_PREFERENCE_KEY, JSON.stringify(next));
    } catch {
      // 存储不可用时只是不记住
    }
    store.setState(next);
  };

  return {
    store,
    setSans: (value) => update({ ...store.getState(), sans: normalizeFonts(value) }),
    setCode: (value) => update({ ...store.getState(), code: normalizeFonts(value) }),
  };
}
