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
import { ACCENT_PRESETS, themeController } from "../theme/index.ts";
import { AccentColorPicker } from "./AccentColorPicker.tsx";

afterEach(() => {
  themeController.setAccent(null);
});

describe("AccentColorPicker", () => {
  it("renders theme default swatch, all presets, custom trigger, and live preview strip", () => {
    themeController.setAccent(null);
    const html = renderToStaticMarkup(<AccentColorPicker />);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-accent-default=""/);
    for (const preset of ACCENT_PRESETS) {
      expect(html).toContain(`data-accent-preset="${preset.id}"`);
    }
    expect(html).toContain('data-accent-custom=""');
    expect(html).toContain('data-accent-preview=""');
  });

  it("marks the selected preset swatch as pressed", () => {
    const preset = ACCENT_PRESETS[1]!;
    themeController.setAccent(preset.color);
    const html = renderToStaticMarkup(<AccentColorPicker />);
    expect(html).toMatch(/aria-pressed="false"[^>]*data-accent-default=""/);
    expect(html).toMatch(new RegExp(`aria-pressed="true"[^>]*data-accent-preset="${preset.id}"`));
    expect(html).not.toContain('data-active="true"');
  });

  it("highlights the custom trigger and displays the uppercase hex for non-preset accents", () => {
    themeController.setAccent("#12ab34");
    const html = renderToStaticMarkup(<AccentColorPicker />);
    expect(html).toMatch(/data-active="true"[^>]*data-accent-custom=""/);
    expect(html).toContain("#12AB34");
  });
});
