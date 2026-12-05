import { ServerMessageKey } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { en } from "./locales/en.ts";
import { zhCN } from "./locales/zh-CN.ts";
import { zhTW } from "./locales/zh-TW.ts";

function flatten(value: unknown, prefix = ""): Record<string, string> {
  if (typeof value === "string") return { [prefix]: value };
  return Object.entries(value as Record<string, unknown>).reduce<Record<string, string>>(
    (all, [key, child]) => ({
      ...all,
      ...flatten(child, prefix === "" ? key : `${prefix}.${key}`),
    }),
    {},
  );
}

const placeholders = (text: string) =>
  [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!).sort();

const sources = { "zh-CN": flatten(zhCN), "zh-TW": flatten(zhTW), en: flatten(en) };

describe("locale resources", () => {
  it("have identical key sets", () => {
    const keys = Object.keys(sources["zh-CN"]).sort();
    expect(Object.keys(sources["zh-TW"]).sort()).toEqual(keys);
    expect(Object.keys(sources.en).sort()).toEqual(keys);
  });

  it("have no empty strings", () => {
    for (const [locale, flat] of Object.entries(sources))
      for (const [key, value] of Object.entries(flat))
        expect(value.trim(), `${locale}:${key}`).not.toBe("");
  });

  it("use the same interpolation placeholders in every language", () => {
    for (const [key, value] of Object.entries(sources["zh-CN"])) {
      expect(placeholders(sources["zh-TW"][key]!), `zh-TW:${key}`).toEqual(placeholders(value));
      expect(placeholders(sources.en[key]!), `en:${key}`).toEqual(placeholders(value));
    }
  });

  it("cover exactly the server message keys", () => {
    const expected = ServerMessageKey.literals.map((key) => `server.${key}`).sort();
    for (const flat of Object.values(sources))
      expect(
        Object.keys(flat)
          .filter((key) => key.startsWith("server."))
          .sort(),
      ).toEqual(expected);
  });
});
