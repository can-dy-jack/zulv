import { describe, expect, it } from "vite-plus/test";
import {
  createLocaleController,
  LOCALE_BOOT_KEY,
  LOCALE_KEY,
  type LocaleEnv,
} from "./controller.ts";

function fakeEnv(initial: Record<string, string> = {}, languages: string[] = ["en-US"]) {
  const data = new Map(Object.entries(initial));
  const listeners: Array<() => void> = [];
  const changed: string[] = [];
  const env: LocaleEnv = {
    storage: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
    },
    document: { documentElement: { lang: "" } },
    languages: () => languages,
    onLanguagesChange: (listener) => void listeners.push(listener),
    i18n: { changeLanguage: (locale) => void changed.push(locale) },
  };
  return {
    env,
    data,
    changed,
    setLanguages: (next: string[]) => {
      languages = next;
      for (const listener of listeners) listener();
    },
  };
}

describe("locale controller", () => {
  it("follows the system language by default", () => {
    const { env, changed } = fakeEnv({}, ["zh-Hant-TW", "en"]);
    const controller = createLocaleController(env);
    expect(controller.store.getState()).toEqual({ preference: "system", locale: "zh-TW" });
    expect(changed).toEqual(["zh-TW"]);
    expect(env.document.documentElement.lang).toBe("zh-TW");
  });

  it("falls back to English when the system language is unsupported", () => {
    const { env } = fakeEnv({}, ["fr-FR"]);
    expect(createLocaleController(env).store.getState().locale).toBe("en");
  });

  it("follows languagechange in system mode", () => {
    const { env, changed, setLanguages } = fakeEnv({}, ["en"]);
    const controller = createLocaleController(env);
    setLanguages(["zh-CN"]);
    expect(controller.store.getState().locale).toBe("zh-CN");
    expect(changed.at(-1)).toBe("zh-CN");
    expect(env.document.documentElement.lang).toBe("zh-CN");
  });

  it("persists an explicit choice and ignores system changes after that", () => {
    const { env, data, setLanguages } = fakeEnv({}, ["en"]);
    const controller = createLocaleController(env);
    controller.setPreference("zh-TW");
    expect(controller.store.getState()).toEqual({ preference: "zh-TW", locale: "zh-TW" });
    expect(data.get(LOCALE_KEY)).toBe('"zh-TW"');
    expect(data.get(LOCALE_BOOT_KEY)).toBe('"zh-TW"');
    setLanguages(["zh-CN"]);
    expect(controller.store.getState().locale).toBe("zh-TW");
  });

  it("stores system as system so it keeps following afterwards", () => {
    const { env, data } = fakeEnv({ [LOCALE_KEY]: '"zh-CN"' }, ["en"]);
    const controller = createLocaleController(env);
    expect(controller.store.getState().locale).toBe("zh-CN");
    controller.setPreference("system");
    expect(data.get(LOCALE_KEY)).toBe('"system"');
    expect(controller.store.getState()).toEqual({ preference: "system", locale: "en" });
  });

  it("restores a saved preference and ignores bad stored values", () => {
    expect(
      createLocaleController(fakeEnv({ [LOCALE_KEY]: '"zh-TW"' }).env).store.getState(),
    ).toEqual({ preference: "zh-TW", locale: "zh-TW" });
    for (const bad of ['"fr"', "not json", "42", "null"])
      expect(
        createLocaleController(fakeEnv({ [LOCALE_KEY]: bad }, ["zh-CN"]).env).store.getState(),
      ).toEqual({ preference: "system", locale: "zh-CN" });
  });

  it("ignores unsupported values from the UI", () => {
    const { env } = fakeEnv({}, ["en"]);
    const controller = createLocaleController(env);
    controller.setPreference("fr");
    expect(controller.store.getState().preference).toBe("system");
  });
});
