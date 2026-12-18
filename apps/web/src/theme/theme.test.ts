import { describe, expect, it } from "vite-plus/test";
import { BOOT_KEY, createThemeController, PREFERENCE_KEY, type ThemeEnv } from "./controller.ts";
import { deriveAccentTokens, normalizeAccent } from "./accent.ts";
import { deriveTheme, parseThemeInput, themeToCss } from "./derive.ts";
import {
  createFontController,
  cssFontStack,
  terminalFontSize,
  FONT_PREFERENCE_KEY,
  parseFontFamilies,
  type FontEnv,
} from "./fonts.ts";
import { BUILTIN_THEMES, zulvDark, zulvLight } from "./themes.ts";
import { TOKEN_NAMES } from "./tokens.ts";

function fakeEnv(initial: Record<string, string> = {}, dark = true) {
  const data = new Map(Object.entries(initial));
  const listeners: Array<() => void> = [];
  const style = { id: "", textContent: "" };
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      props: {} as Record<string, string>,
      removeProperty(name: string) {
        delete this.props[name];
        return "";
      },
      setProperty(name: string, value: string) {
        this.props[name] = value;
      },
    },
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
    const derived = deriveTheme(zulvDark, {
      id: "derived",
      name: "Derived",
      colorScheme: "dark",
      tokens: { "bg-app": "#080c16" },
      terminal: { ansi: { 0: "#1b2335" } },
    });
    expect(derived.tokens["bg-app"]).toBe("#080c16");
    expect(derived.tokens["syntax-keyword"]).toBe(zulvDark.tokens["syntax-keyword"]);
    expect(derived.terminal.ansi[0]).toBe("#1b2335");
    expect(derived.terminal.ansi[1]).toBe(zulvDark.terminal.ansi[1]);
    expect(derived.terminal.ansi).toHaveLength(16);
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
    expect(fake.style.textContent).toContain('html[data-theme="zulv-dark"]');
    expect(fake.style.textContent).toContain('html[data-theme="zulv-light"]');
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
    controller.importTheme({
      id: "ocean",
      name: "Ocean",
      colorScheme: "dark",
      tokens: { accent: "#0af" },
    });
    controller.setMode("dark");
    controller.setTheme("dark", "ocean");
    const restored = createThemeController(fakeEnv(Object.fromEntries(fake.data)).env);
    expect(restored.store.getState().preference).toEqual({
      mode: "dark",
      light: "zulv-light",
      dark: "ocean",
      accents: {},
    });
    expect(restored.store.getState().resolved.id).toBe("ocean");
  });

  it("ignores stored preferences that point at unknown or wrong-scheme themes", () => {
    const stored = JSON.stringify({ mode: "dark", light: "zulv-dark", dark: "gone" });
    const controller = createThemeController(fakeEnv({ [PREFERENCE_KEY]: stored }).env);
    expect(controller.store.getState().preference).toEqual({
      mode: "dark",
      light: "zulv-light",
      dark: "zulv-dark",
      accents: {},
    });
  });

  // 主题被删掉(zulv-navy 那次)时,存着旧 id 的用户要静默退回默认深色,不要报错
  it("falls back to the default theme when the stored one no longer exists", () => {
    const stored = JSON.stringify({ mode: "dark", light: "zulv-light", dark: "zulv-navy" });
    const controller = createThemeController(fakeEnv({ [PREFERENCE_KEY]: stored }).env);
    expect(controller.store.getState().preference.dark).toBe("zulv-dark");
    expect(controller.store.getState().resolved.id).toBe("zulv-dark");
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
      controller.importTheme({ id: "zulv-dark", name: "x", colorScheme: "dark" }),
    ).toThrow();
  });
});

describe("accent", () => {
  it("normalizeAccent only accepts #rrggbb", () => {
    expect(normalizeAccent("#FF8800")).toBe("#ff8800");
    for (const bad of ["red", "#fff", "#ff880", "#ff8800;x", "", null, 3])
      expect(normalizeAccent(bad), String(bad)).toBeNull();
  });

  it("derives a full set, with readable text on light and dark accents", () => {
    expect(deriveAccentTokens("#ffd400", "dark")["accent-fg"]).not.toBe("#ffffff");
    expect(deriveAccentTokens("#1a3a8f", "dark")["accent-fg"]).toBe("#ffffff");
    expect(deriveAccentTokens("#3d8bff", "dark")["accent-subtle"]).toBe("rgba(61, 139, 255, 0.14)");
    expect(deriveAccentTokens("#3d8bff", "light")["accent-hover"]).toContain("black");
  });

  it("overrides accent tokens on <html> and restores the theme's own when cleared", () => {
    const { env, root, data } = fakeEnv();
    const controller = createThemeController(env);
    const style = root.style as unknown as { props: Record<string, string> };
    expect(style.props["--accent"]).toBeUndefined();
    controller.setAccent("#8b6cf0");
    expect(style.props["--accent"]).toBe("#8b6cf0");
    expect(controller.store.getState().resolved.tokens.accent).toBe("#8b6cf0");
    expect(JSON.parse(data.get(PREFERENCE_KEY)!).accents["zulv-dark"]).toBe("#8b6cf0");
    controller.setAccent("not a color");
    expect(style.props["--accent"]).toBe("#8b6cf0");
    controller.setAccent(null);
    expect(style.props["--accent"]).toBeUndefined();
    expect(controller.store.getState().resolved.tokens.accent).toBe(zulvDark.tokens.accent);
  });

  it("migrates the old global accent to the selected light and dark themes", () => {
    const stored = (accent: string) =>
      fakeEnv({ [PREFERENCE_KEY]: JSON.stringify({ mode: "dark", accent }) });
    expect(
      createThemeController(stored("#2fc4a8").env).store.getState().preference.accents,
    ).toEqual({ "zulv-light": "#2fc4a8", "zulv-dark": "#2fc4a8" });
    expect(createThemeController(stored("url(x)").env).store.getState().preference.accents).toEqual(
      {},
    );
  });

  it("keeps each theme's accent separate", () => {
    const { env, root } = fakeEnv();
    const controller = createThemeController(env);
    const style = root.style as unknown as { props: Record<string, string> };
    const tokyo = BUILTIN_THEMES.find((theme) => theme.id === "tokyo-night")!;
    controller.setAccent("#8b6cf0");
    controller.setTheme("dark", "tokyo-night");
    expect(style.props["--accent"]).toBeUndefined();
    expect(controller.store.getState().resolved.tokens.accent).toBe(tokyo.tokens.accent);
    controller.setAccent("#ec5f9a");
    expect(style.props["--accent"]).toBe("#ec5f9a");
    controller.setTheme("dark", "zulv-dark");
    expect(style.props["--accent"]).toBe("#8b6cf0");
    expect(controller.store.getState().preference.accents).toEqual({
      "zulv-dark": "#8b6cf0",
      "tokyo-night": "#ec5f9a",
    });
  });

  it("forgets the accent of a removed custom theme", () => {
    const controller = createThemeController(fakeEnv().env);
    controller.importTheme({ id: "ocean", name: "Ocean", colorScheme: "dark" });
    controller.setTheme("dark", "ocean");
    controller.setAccent("#00aaff");
    expect(controller.store.getState().preference.accents).toEqual({ ocean: "#00aaff" });
    controller.removeTheme("ocean");
    expect(controller.store.getState().preference.accents).toEqual({});
  });
});

describe("fonts", () => {
  const fakeFontEnv = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    const props: Record<string, string> = {};
    const dataset: Record<string, string> = {};
    const env = {
      storage: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
      },
      document: {
        documentElement: {
          dataset,
          style: {
            setProperty: (name: string, value: string) => void (props[name] = value),
            removeProperty: (name: string) => void delete props[name],
          },
        },
      },
    } as unknown as FontEnv;
    return { env, data, props, dataset };
  };

  it("builds a quoted stack that falls back to the default", () => {
    expect(cssFontStack("Fira Code, monospace", "var(--x)")).toBe(
      '"Fira Code", monospace, var(--x)',
    );
  });

  it("strips characters that could escape the CSS declaration", () => {
    expect(parseFontFamilies('Foo"; color: red; {x}, Bar')).toEqual(["Foo color: red x", "Bar"]);
    expect(parseFontFamilies(42)).toEqual([]);
  });

  it("applies, persists and restores custom fonts", () => {
    const fake = fakeFontEnv();
    const controller = createFontController(fake.env);
    expect(fake.props).toEqual({});
    controller.setSans("Inter,  PingFang SC ");
    expect(fake.props["--font-sans-custom"]).toBe(
      '"Inter", "PingFang SC", var(--font-sans-default)',
    );
    expect(JSON.parse(fake.data.get(FONT_PREFERENCE_KEY)!)).toEqual({
      sans: "Inter, PingFang SC",
      code: "",
      size: "md",
      codeSize: "md",
    });
    controller.setSans("");
    expect(fake.props).toEqual({});
  });

  it("restores the saved preference and ignores bad data", () => {
    const saved = fakeFontEnv({
      [FONT_PREFERENCE_KEY]: JSON.stringify({ code: "JetBrains Mono" }),
    });
    const controller = createFontController(saved.env);
    expect(controller.store.getState()).toEqual({
      sans: "",
      code: "JetBrains Mono",
      size: "md",
      codeSize: "md",
    });
    expect(saved.props["--font-mono-custom"]).toContain('"JetBrains Mono"');
    const bad = createFontController(fakeFontEnv({ [FONT_PREFERENCE_KEY]: "{oops" }).env);
    expect(bad.store.getState()).toEqual({ sans: "", code: "", size: "md", codeSize: "md" });
  });

  it("applies and persists the size steps as <html> data attributes", () => {
    const fake = fakeFontEnv();
    const controller = createFontController(fake.env);
    expect(fake.dataset).toEqual({});
    controller.setSize("lg");
    controller.setCodeSize("sm");
    expect(fake.dataset).toEqual({ fontSize: "lg", codeSize: "sm" });
    expect(JSON.parse(fake.data.get(FONT_PREFERENCE_KEY)!)).toMatchObject({
      size: "lg",
      codeSize: "sm",
    });
    // 默认档不带属性,base.css 的 :root 就是默认档
    controller.setSize("md");
    expect(fake.dataset).toEqual({ codeSize: "sm" });
    const restored = fakeFontEnv({
      [FONT_PREFERENCE_KEY]: JSON.stringify({ size: "xl", codeSize: "huge" }),
    });
    expect(createFontController(restored.env).store.getState()).toMatchObject({
      size: "xl",
      codeSize: "md",
    });
    expect(restored.dataset).toEqual({ fontSize: "xl" });
  });

  it("derives the terminal font size from both steps", () => {
    expect(terminalFontSize(13, { size: "md", codeSize: "md" })).toBe(13);
    expect(terminalFontSize(13, { size: "xl", codeSize: "lg" })).toBe(16);
    expect(terminalFontSize(12, { size: "sm", codeSize: "sm" })).toBe(10);
  });
});
