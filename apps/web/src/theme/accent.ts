import type { ColorScheme, TokenName } from "./tokens.ts";

/** 强调色相关的 token:用户自定义强调色时,这几个由一个主色派生并覆盖主题自带的值。 */
export const ACCENT_TOKENS = [
  "accent",
  "accent-hover",
  "accent-subtle",
  "accent-fg",
  "accent-glow",
  "link",
] as const satisfies readonly TokenName[];

export type AccentTokens = Readonly<Record<(typeof ACCENT_TOKENS)[number], string>>;

/** 外观页里的预设色板(值是数据,不是样式);显示名读 `appearance.colors.<id>`。 */
export const ACCENT_PRESETS = [
  { id: "gold", color: "#eec643" },
  { id: "oceanBlue", color: "#22579a" },
  { id: "plum", color: "#5e3545" },
  { id: "turquoise", color: "#3fc2c4" },
  { id: "raspberry", color: "#b8125a" },
  { id: "periwinkle", color: "#7088c0" },
  { id: "pine", color: "#145443" },
  { id: "peach", color: "#e6bdb5" },
  { id: "burgundy", color: "#7a0c18" },
  { id: "blush", color: "#ebb3bb" },
  { id: "tangerine", color: "#e2702b" },
  { id: "sage", color: "#93ae7c" },
] as const;

const HEX = /^#[0-9a-f]{6}$/i;

/** 只接受 #rrggbb,返回小写;其他一律 null(值会被写进 CSS,不能放行任意字符串)。 */
export function normalizeAccent(value: unknown): string | null {
  return typeof value === "string" && HEX.test(value) ? value.toLowerCase() : null;
}

function channels(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG 相对亮度,用来决定主色上的文字用深色还是白色。 */
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 由一个主色派生出整套强调色 token。深色主题往亮处调 hover/链接,浅色主题往暗处调。 */
export function deriveAccentTokens(accent: string, scheme: ColorScheme): AccentTokens {
  const [r, g, b] = channels(accent);
  const dark = scheme === "dark";
  const toward = dark ? "white" : "black";
  return {
    accent,
    "accent-hover": `color-mix(in srgb, ${accent}, ${toward} ${dark ? 16 : 14}%)`,
    "accent-subtle": `rgba(${r}, ${g}, ${b}, ${dark ? 0.14 : 0.1})`,
    "accent-fg": luminance(accent) > 0.4 ? "#111318" : "#ffffff",
    "accent-glow": `rgba(${r}, ${g}, ${b}, ${dark ? 0.45 : 0.35})`,
    link: `color-mix(in srgb, ${accent}, ${toward} ${dark ? 28 : 18}%)`,
  };
}
