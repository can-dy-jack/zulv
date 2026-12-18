import { createStore, type Store } from "@zulv/client-runtime/store";

export interface FontPreference {
  /** 界面字体:逗号分隔的字体名;空串表示用默认。 */
  readonly sans: string;
  /** 代码/终端字体,同上。 */
  readonly code: string;
  /** 界面字号档位:换 base.css 里的整张字号刻度。 */
  readonly size: FontSizeStep;
  /** 代码字号档位:代码块、工具输出、diff、终端在所在区域的字号上再加减。 */
  readonly codeSize: FontSizeStep;
}

/** 字号的四档。"默认"(md)就是不设,<html> 上不带对应的 data 属性。 */
export const FONT_SIZE_STEPS = ["sm", "md", "lg", "xl"] as const;
export type FontSizeStep = (typeof FONT_SIZE_STEPS)[number];

/** 每档相对默认的 px 增量:界面字号表里 --fs-4 = 13 + 增量,代码字号的 --code-delta 就是它(base.css,有测试核对)。 */
export const FONT_SIZE_DELTA: Readonly<Record<FontSizeStep, number>> = {
  sm: -1,
  md: 0,
  lg: 1,
  xl: 2,
};

/** 界面正文(--font-size-base / --fs-5)在各档对应的 px 值。 */
export function interfaceFontSizePx(step: FontSizeStep): number {
  return 14 + FONT_SIZE_DELTA[step];
}

/** 代码块(--font-size-code = max(10px, --fs-3 + --code-delta))在当前两档联动下的 px 值。 */
export function codeFontSizePx(sizeStep: FontSizeStep, codeStep: FontSizeStep): number {
  return Math.max(10, 12 + FONT_SIZE_DELTA[sizeStep] + FONT_SIZE_DELTA[codeStep]);
}

const isFontSizeStep = (value: unknown): value is FontSizeStep =>
  (FONT_SIZE_STEPS as ReadonlyArray<unknown>).includes(value);
const normalizeStep = (value: unknown): FontSizeStep => (isFontSizeStep(value) ? value : "md");

/** xterm 不读 CSS:按界面档位和代码档位从默认字号推出终端的字号(默认档就是传进来的 base)。 */
export function terminalFontSize(
  base: number,
  preference: Pick<FontPreference, "size" | "codeSize">,
) {
  return Math.max(
    9,
    base + FONT_SIZE_DELTA[preference.size] + FONT_SIZE_DELTA[preference.codeSize],
  );
}

export interface FontEnv {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly document: Document;
}

export const FONT_PREFERENCE_KEY = "zulv.fonts";

const DEFAULT_PREFERENCE: FontPreference = { sans: "", code: "", size: "md", codeSize: "md" };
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
  setSize(step: FontSizeStep): void;
  setCodeSize(step: FontSizeStep): void;
}

export function createFontController(env: FontEnv): FontController {
  let initial = DEFAULT_PREFERENCE;
  try {
    const raw = env.storage.getItem(FONT_PREFERENCE_KEY);
    const parsed = (raw === null ? null : JSON.parse(raw)) as Partial<FontPreference> | null;
    initial = {
      sans: normalizeFonts(parsed?.sans),
      code: normalizeFonts(parsed?.code),
      size: normalizeStep(parsed?.size),
      codeSize: normalizeStep(parsed?.codeSize),
    };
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
    // 首帧由 public/theme-boot.js 按同一份偏好先设好,这里保持一致
    const steps = [
      ["fontSize", preference.size],
      ["codeSize", preference.codeSize],
    ] as const;
    for (const [name, step] of steps)
      if (step === "md") delete root.dataset[name];
      else root.dataset[name] = step;
  }

  store.subscribe(() => apply(store.getState()));
  apply(initial);

  const update = (next: FontPreference) => {
    const current = store.getState();
    if (
      next.sans === current.sans &&
      next.code === current.code &&
      next.size === current.size &&
      next.codeSize === current.codeSize
    )
      return;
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
    setSize: (step) => update({ ...store.getState(), size: normalizeStep(step) }),
    setCodeSize: (step) => update({ ...store.getState(), codeSize: normalizeStep(step) }),
  };
}
