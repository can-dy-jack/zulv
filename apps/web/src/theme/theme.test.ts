import { describe, expect, it } from "vite-plus/test";
import { BOOT_KEY, createThemeController, PREFERENCE_KEY, type ThemeEnv } from "./controller.ts";
import { deriveTheme, parseThemeInput, themeToCss } from "./derive.ts";
import { BUILTIN_THEMES, graphite, zulvDark, zulvLight } from "./themes.ts";
import { TOKEN_NAMES } from "./tokens.ts";

function fakeEnv(initial: Record<string, string> = {}, dark = true) {
  const data = new Map(Object.entries(initial));
  const listeners: Array<() => void> = [];
  const style = { id: "", textContent: "" };
  const root = {
    dataset: {} as Record<string, string>,
    style: { removeProperty: () => "" },
  };
  const media = {
    matches: dark,
    addEventListener: (_type: string, listener: () => void) => void listeners.push(listener),
  };
  const document = {
    getElementById: () => style,
    createElement: () => style,
    head: { appendChild: () => style },
    documentElement: root,
  };
  const env = {
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    },
    document,
    media,
  } as unknown as ThemeEnv;
  return {
    env,
    data,
    root,
    style,
    setSystemDark(value: boolean) {
      media.matches = value;
      listeners.forEach((listener) => listener());
    },
  };
}

describe("themes", () => {
  it("define every token with a non-empty value", () => {
    for (const theme of BUILTIN_THEMES)
      for (const name of TOKEN_NAMES)
        expect(theme.tokens[name], `${theme.id}:${name}`).toBeTruthy();
  });

  it("use unique ids and cover both color schemes", () => {
    expect(new Set(BUILTIN_THEMES.map((theme) => theme.id)).size).toBe(BUILTIN_THEMES.length);
    expect(BUILTIN_THEMES.map((theme) => theme.colorScheme)).toEqual(
      expect.arrayContaining(["light", "dark"]),
    );
  });

  it("derive: overrides tokens and individual ansi slots, keeps the rest", () => {
    expect(graphite.tokens.accent).not.toBe(zulvDark.tokens.accent);
    expect(graphite.tokens["syntax-keyword"]).toBe(zulvDark.tokens["syntax-keyword"]);
    expect(graphite.terminal.ansi[4]).toBe("#5aa2ff");
    expect(graphite.terminal.ansi[1]).toBe(zulvDark.terminal.ansi[1]);
    expect(graphite.terminal.ansi).toHaveLength(16);
  });

  it("themeToCss scopes variables to the theme id and sets color-scheme", () => {
    const css = themeToCss(zulvLight);
    expect(css).toContain('html[data-theme="zulv-light"]');
    expect(css).toContain("color-scheme: light;");
    expect(css).toContain(`--accent: ${zulvLight.tokens.accent};`);
  });
});

describe("parseThemeInput", () => {
  const valid = { id: "ocean", name: "Ocean", colorScheme: "dark", tokens: { accent: "#00f" } };

  it("accepts a partial theme", () => {
    expect(parseThemeInput(valid).tokens).toEqual({ accent: "#00f" });
  });

  it.each([
    [null],
    [{ ...valid, id: "Bad Id" }],
    [{ ...valid, name: "" }],
    [{ ...valid, colorScheme: "sepia" }],
    [{ ...valid, tokens: { nope: "#fff" } }],
    [{ ...valid, tokens: { accent: "red; } body { display: none" } }],
    [{ ...valid, tokens: { accent: "url(/*x*/)" } }],
  ])("rejects %j", (value) => {
    expect(() => parseThemeInput(value)).toThrow();
  });

  it("deriveTheme fills in missing tokens from the base", () => {
    const theme = deriveTheme(zulvDark, parseThemeInput(valid));
    expect(theme.tokens.accent).toBe("#00f");
    expect(theme.tokens["bg-app"]).toBe(zulvDark.tokens["bg-app"]);
  });
});

describe("theme controller", () => {
  it("defaults to following the system, with the Zulv themes", () => {
    const light = createThemeController(fakeEnv({}, false).env);
    expect(light.store.getState().resolved.id).toBe("zulv-light");
    const dark = createThemeController(fakeEnv({}, true).env);
    expect(dark.store.getState().resolved.id).toBe("zulv-dark");
  });

  it("applies the theme to <html> and records a boot hint", () => {
    const fake = fakeEnv();
    createThemeController(fake.env);
    expect(fake.root.dataset.theme).toBe("zulv-dark");
    expect(fake.style.textContent).toContain('html[data-theme="graphite"]');
    expect(JSON.parse(fake.data.get(BOOT_KEY)!)).toEqual({
      scheme: "dark",
      bg: zulvDark.tokens["bg-app"],
    });
  });

  it("follows system changes only in system mode", () => {
    const fake = fakeEnv({}, true);
    const controller = createThemeController(fake.env);
    fake.setSystemDark(false);
    expect(controller.store.getState().resolved.id).toBe("zulv-light");
    controller.setMode("dark");
    fake.setSystemDark(false);
    expect(controller.store.getState().resolved.id).toBe("zulv-dark");
  });

  it("persists the preference and restores it", () => {
    const fake = fakeEnv();
    const controller = createThemeController(fake.env);
    controller.setMode("dark");
    controller.setTheme("dark", "graphite");
    const restored = createThemeController(fakeEnv(Object.fromEntries(fake.data)).env);
    expect(restored.store.getState().preference).toEqual({
      mode: "dark",
      light: "zulv-light",
      dark: "graphite",
    });
    expect(restored.store.getState().resolved.id).toBe("graphite");
  });

  it("ignores stored preferences that point at unknown or wrong-scheme themes", () => {
    const stored = JSON.stringify({ mode: "dark", light: "zulv-dark", dark: "gone" });
    const controller = createThemeController(fakeEnv({ [PREFERENCE_KEY]: stored }).env);
    expect(controller.store.getState().preference).toEqual({
      mode: "dark",
      light: "zulv-light",
      dark: "zulv-dark",
    });
  });

  it("imports, persists and removes custom themes", () => {
    const fake = fakeEnv();
    const controller = createThemeController(fake.env);
    const imported = controller.importTheme({
      id: "ocean",
      name: "Ocean",
      colorScheme: "dark",
      tokens: { accent: "#0af" },
    });
    expect(imported.tokens["bg-app"]).toBe(zulvDark.tokens["bg-app"]);
    expect(fake.style.textContent).toContain('html[data-theme="ocean"]');

    controller.setTheme("dark", "ocean");
    expect(controller.store.getState().resolved.id).toBe("ocean");
    expect(
      createThemeController(fakeEnv(Object.fromEntries(fake.data)).env).store.getState().resolved
        .id,
    ).toBe("ocean");

    controller.removeTheme("ocean");
    expect(controller.store.getState().resolved.id).toBe("zulv-dark");
    expect(() =>
      controller.importTheme({ id: "graphite", name: "x", colorScheme: "dark" }),
    ).toThrow();
  });
});
