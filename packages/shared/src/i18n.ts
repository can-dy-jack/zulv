export const SUPPORTED_LOCALES = ["zh-CN", "zh-TW", "en"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const FALLBACK_LOCALE: Locale = "en";

/** 每种语言用它自己的写法显示,不翻译。 */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
};

export const isLocale = (value: unknown): value is Locale =>
  typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);

const TRADITIONAL_REGIONS = new Set(["tw", "hk", "mo"]);

function matchLocale(tag: string): Locale | null {
  const [language, ...rest] = tag.toLowerCase().replaceAll("_", "-").split("-");
  if (language === "en") return "en";
  if (language !== "zh") return null;
  if (rest.includes("hant")) return "zh-TW";
  if (rest.includes("hans")) return "zh-CN";
  return rest.some((part) => TRADITIONAL_REGIONS.has(part)) ? "zh-TW" : "zh-CN";
}

/** 按用户偏好顺序取第一个受支持的语言;都不支持就回退英文。 */
export function resolveLocale(languages: readonly string[]): Locale {
  for (const tag of languages) {
    const locale = matchLocale(tag);
    if (locale !== null) return locale;
  }
  return FALLBACK_LOCALE;
}
