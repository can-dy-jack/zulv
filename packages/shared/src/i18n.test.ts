import { describe, expect, it } from "vite-plus/test";
import { isLocale, resolveLocale } from "./i18n.ts";

describe("resolveLocale", () => {
  it.each([
    [["zh-CN"], "zh-CN"],
    [["zh"], "zh-CN"],
    [["zh-SG"], "zh-CN"],
    [["zh-Hans-CN"], "zh-CN"],
    [["zh-TW"], "zh-TW"],
    [["zh-HK"], "zh-TW"],
    [["zh-MO"], "zh-TW"],
    [["zh-Hant"], "zh-TW"],
    [["zh-Hant-HK"], "zh-TW"],
    [["zh_TW"], "zh-TW"],
    [["en-GB"], "en"],
    [["EN"], "en"],
    [["fr"], "en"],
    [["fr-FR", "de"], "en"],
    [["fr", "zh-TW"], "zh-TW"],
    [["ja", "en-US", "zh-CN"], "en"],
    [[], "en"],
  ] as const)("%j -> %s", (languages, expected) => {
    expect(resolveLocale(languages)).toBe(expected);
  });
});

describe("isLocale", () => {
  it("accepts only supported locales", () => {
    expect(isLocale("zh-TW")).toBe(true);
    expect(isLocale("fr")).toBe(false);
    expect(isLocale(null)).toBe(false);
  });
});
