import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  const data = new Map<string, string>();
  const style = { id: "", textContent: "" };
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      removeProperty: () => "",
      setProperty: () => {},
    },
  };
  if (typeof globalThis.window === "undefined") {
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
      },
      configurable: true,
    });
  }
  if (typeof globalThis.document === "undefined") {
    Object.defineProperty(globalThis, "document", {
      value: {
        getElementById: () => style,
        createElement: () => style,
        head: { appendChild: () => style },
        documentElement: root,
      },
      configurable: true,
    });
  }
  if (typeof globalThis.matchMedia === "undefined") {
    Object.defineProperty(globalThis, "matchMedia", {
      value: () => ({
        matches: true,
        addEventListener: () => {},
      }),
      configurable: true,
    });
  }
});

import "../i18n/index.ts";
import { BUILTIN_THEMES, DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME } from "../theme/themes.ts";
import { themeController } from "../theme/index.ts";
import { ThemeGallery, ThemeModePicker } from "./ThemePicker.tsx";

afterEach(() => {
  themeController.setMode("system");
  themeController.setTheme("light", DEFAULT_LIGHT_THEME);
  themeController.setTheme("dark", DEFAULT_DARK_THEME);
  themeController.setAccent(null);
});

describe("ThemeModePicker", () => {
  it("renders three visual mode radio cards and marks the selected mode", () => {
    themeController.setMode("light");
    const html = renderToStaticMarkup(<ThemeModePicker />);
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('data-theme-mode="system"');
    expect(html).toContain('data-theme-mode="light"');
    expect(html).toContain('data-theme-mode="dark"');
    expect(html).toMatch(/aria-checked="true"[^>]*data-theme-mode="light"/);
  });
});

describe("ThemeGallery", () => {
  it("shows light/dark slot tabs in system mode", () => {
    themeController.setMode("system");
    const html = renderToStaticMarkup(<ThemeGallery />);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-scheme-tab="light"');
    expect(html).toContain('data-scheme-tab="dark"');
  });

  it("renders all light theme cards without slot tabs in light mode", () => {
    themeController.setMode("light");
    themeController.setTheme("light", "editorial");
    const html = renderToStaticMarkup(<ThemeGallery />);
    expect(html).not.toContain('role="tablist"');
    for (const theme of BUILTIN_THEMES.filter((item) => item.colorScheme === "light")) {
      expect(html).toContain(`data-theme-card="${theme.id}"`);
    }
    expect(html).toMatch(/aria-checked="true"[^>]*data-theme-card="editorial"/);
  });

  it("renders all dark theme cards and shows custom accent indicator when overridden", () => {
    themeController.setMode("dark");
    themeController.setTheme("dark", "tokyo-night");
    themeController.setAccent("#12ab34");
    const html = renderToStaticMarkup(<ThemeGallery />);
    expect(html).not.toContain('role="tablist"');
    for (const theme of BUILTIN_THEMES.filter((item) => item.colorScheme === "dark")) {
      expect(html).toContain(`data-theme-card="${theme.id}"`);
    }
    expect(html).toMatch(/aria-checked="true"[^>]*data-theme-card="tokyo-night"/);
    expect(html).toContain("#12AB34");
  });
});
