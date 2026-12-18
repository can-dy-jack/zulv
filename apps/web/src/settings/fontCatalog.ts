export type FontSlot = "sans" | "code";

export interface FontPreset {
  readonly id: string;
  /** 写进 CSS 偏好的字体名。 */
  readonly family: string;
  /** 列表中的显示名（缺省与 family 相同）。 */
  readonly label?: string;
  /** 供搜索匹配的别名（中英文俗称）。 */
  readonly keywords?: string;
  /** 随应用打包内置，无需检测本机安装。 */
  readonly bundled?: true;
}

export const SANS_FONT_PRESETS: readonly FontPreset[] = [
  { id: "inter", family: "Inter Variable", label: "Inter", keywords: "inter", bundled: true },
  { id: "pingfang-sc", family: "PingFang SC", keywords: "苹方 蘋果 pingfang" },
  { id: "sf-pro", family: "SF Pro Text", keywords: "apple san francisco sf pro" },
  { id: "segoe-ui", family: "Segoe UI", keywords: "windows segoe" },
  { id: "noto-sans-sc", family: "Noto Sans SC", keywords: "思源黑体 思源黑體 noto sans" },
  { id: "harmony-sans", family: "HarmonyOS Sans SC", keywords: "鸿蒙 鴻蒙 harmony" },
  { id: "misans", family: "MiSans", keywords: "小米 misans" },
  { id: "yahei", family: "Microsoft YaHei", keywords: "微软雅黑 微軟雅黑 yahei" },
  { id: "hiragino", family: "Hiragino Sans GB", keywords: "冬青黑体 hiragino" },
  { id: "ui-rounded", family: "ui-rounded", label: "UI Rounded", keywords: "圆体 圓體 rounded" },
  { id: "noto-serif-sc", family: "Noto Serif SC", keywords: "思源宋体 思源宋體 衬线 serif" },
  { id: "songti", family: "Songti SC", keywords: "宋体 宋體 衬线 songti" },
  { id: "georgia", family: "Georgia", keywords: "衬线 serif georgia" },
];

export const CODE_FONT_PRESETS: readonly FontPreset[] = [
  { id: "jetbrains-mono", family: "JetBrains Mono", keywords: "jetbrains jb mono" },
  { id: "fira-code", family: "Fira Code", keywords: "fira code ligature" },
  { id: "maple-mono", family: "Maple Mono", keywords: "maple mono" },
  { id: "sarasa-mono-sc", family: "Sarasa Mono SC", keywords: "更纱黑体 更紗黑體 sarasa" },
  { id: "cascadia-code", family: "Cascadia Code", keywords: "cascadia microsoft" },
  { id: "sf-mono", family: "SF Mono", keywords: "apple sf mono" },
  { id: "geist-mono", family: "Geist Mono", keywords: "vercel geist" },
  { id: "menlo", family: "Menlo", keywords: "macos menlo" },
  { id: "consolas", family: "Consolas", keywords: "windows consolas" },
  { id: "ibm-plex-mono", family: "IBM Plex Mono", keywords: "ibm plex" },
  { id: "source-code-pro", family: "Source Code Pro", keywords: "adobe source code" },
  { id: "hack", family: "Hack", keywords: "hack" },
  { id: "iosevka", family: "Iosevka", keywords: "iosevka" },
  { id: "monaco", family: "Monaco", keywords: "macos monaco" },
];

export const FONT_PRESETS: Readonly<Record<FontSlot, readonly FontPreset[]>> = {
  sans: SANS_FONT_PRESETS,
  code: CODE_FONT_PRESETS,
};

const BUNDLED_FAMILIES = new Set(
  [...SANS_FONT_PRESETS, ...CODE_FONT_PRESETS]
    .filter((item) => item.bundled === true)
    .map((item) => item.family.toLowerCase()),
);

const UNIVERSAL_GENERICS = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
]);

const BASE_FAMILIES = ["monospace", "sans-serif", "serif"] as const;
const PROBE_TEXT = "mmmmmmmmmmlli0123456789WW永国";
const PROBE_SIZE = "48px";

let probeCtx: CanvasRenderingContext2D | null | undefined;
let baseWidths: readonly number[] | null = null;
const availabilityCache = new Map<string, boolean>();
let loadedLocalFonts: readonly string[] | null = null;
let loadedLocalSet: ReadonlySet<string> | null = null;

function getProbeContext(): CanvasRenderingContext2D | null {
  if (probeCtx !== undefined) return probeCtx;
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    probeCtx = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    probeCtx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  } catch {
    probeCtx = null;
  }
  return probeCtx;
}

function getBaseWidths(ctx: CanvasRenderingContext2D): readonly number[] {
  if (baseWidths !== null) return baseWidths;
  baseWidths = BASE_FAMILIES.map((base) => {
    ctx.font = `${PROBE_SIZE} ${base}`;
    return ctx.measureText(PROBE_TEXT).width;
  });
  return baseWidths;
}

/**
 * 检测某个字体在本机是否可用：
 * - 内置字体与通用族名直接返回 true；
 * - 若已加载本机字体列表，先查本机名单；
 * - 否则通过 Canvas 对比三种基准族（monospace/sans-serif/serif）的渲染宽度；
 * - 无 Canvas 环境（如 SSR/单测）返回 null 表示无法判断。
 */
export function isFontAvailable(family: string): boolean | null {
  const clean = family.trim();
  if (clean === "") return null;
  const lower = clean.toLowerCase();
  if (BUNDLED_FAMILIES.has(lower) || UNIVERSAL_GENERICS.has(lower)) return true;
  if (loadedLocalSet !== null && loadedLocalSet.has(lower)) return true;
  const cached = availabilityCache.get(lower);
  if (cached !== undefined) return cached;

  const ctx = getProbeContext();
  if (ctx === null) return null;

  const baselines = getBaseWidths(ctx);
  const quoted = lower === "ui-rounded" ? "ui-rounded" : `"${clean.replace(/"/g, "")}"`;
  let detected = false;
  for (let i = 0; i < BASE_FAMILIES.length; i++) {
    ctx.font = `${PROBE_SIZE} ${quoted}, ${BASE_FAMILIES[i]!}`;
    const width = ctx.measureText(PROBE_TEXT).width;
    if (Math.abs(width - baselines[i]!) > 0.01) {
      detected = true;
      break;
    }
  }
  availabilityCache.set(lower, detected);
  return detected;
}

interface LocalFontData {
  readonly family: string;
}

type QueryLocalFontsFn = () => Promise<readonly LocalFontData[]>;

function getQueryLocalFonts(): QueryLocalFontsFn | null {
  if (typeof window === "undefined") return null;
  const fn = (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts;
  return typeof fn === "function" ? (fn as QueryLocalFontsFn) : null;
}

/** 当前运行环境（Chromium / Electron）是否支持 Local Font Access API。 */
export function canQueryLocalFonts(): boolean {
  return getQueryLocalFonts() !== null;
}

/** 返回已缓存的本机字体家族名列表（未加载过时为 null）。 */
export function getCachedLocalFonts(): readonly string[] | null {
  return loadedLocalFonts;
}

/** 将 queryLocalFonts() 返回的原始字重条目去重并排序为干净的家族名列表。 */
export function dedupeFontFamilies(entries: readonly { readonly family?: unknown }[]): string[] {
  const seen = new Map<string, string>();
  for (const entry of entries) {
    if (typeof entry.family !== "string") continue;
    const trimmed = entry.family.trim();
    if (trimmed === "") continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) seen.set(key, trimmed);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** 请求并缓存本机已安装的全部字体家族名。 */
export async function loadLocalFontFamilies(): Promise<readonly string[]> {
  if (loadedLocalFonts !== null) return loadedLocalFonts;
  const query = getQueryLocalFonts();
  if (query === null) return [];
  const raw = await query();
  const families = dedupeFontFamilies(raw);
  loadedLocalFonts = families;
  loadedLocalSet = new Set(families.map((name) => name.toLowerCase()));
  for (const key of loadedLocalSet) availabilityCache.set(key, true);
  return families;
}

/** 查找某个字体值是否命中精选预设（仅当输入为单个字体名时）。 */
export function findFontPreset(slot: FontSlot, value: string): FontPreset | undefined {
  const lower = value.trim().toLowerCase();
  if (lower === "") return undefined;
  return FONT_PRESETS[slot].find((item) => item.family.toLowerCase() === lower);
}

/** 仅用于单测重置模块缓存。 */
export function resetFontCatalogCacheForTests(): void {
  probeCtx = undefined;
  baseWidths = null;
  availabilityCache.clear();
  loadedLocalFonts = null;
  loadedLocalSet = null;
}
