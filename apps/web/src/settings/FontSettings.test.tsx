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
import {
  codeFontSizePx,
  fontController,
  FONT_SIZE_STEPS,
  interfaceFontSizePx,
} from "../theme/index.ts";
import {
  dedupeFontFamilies,
  findFontPreset,
  isFontAvailable,
  resetFontCatalogCacheForTests,
} from "./fontCatalog.ts";
import { FontFamilyPicker, FontSizeSteps, TypographyPreview } from "./FontSettings.tsx";

afterEach(() => {
  fontController.setSans("");
  fontController.setCode("");
  fontController.setSize("md");
  fontController.setCodeSize("md");
  resetFontCatalogCacheForTests();
});

describe("fontCatalog", () => {
  it("deduplicates and sorts raw local font entries", () => {
    expect(
      dedupeFontFamilies([
        { family: "  JetBrains Mono " },
        { family: "jetbrains mono" },
        { family: "Fira Code" },
        { family: "" },
        { family: 123 },
        { family: "Apple SD Gothic Neo" },
      ]),
    ).toEqual(["Apple SD Gothic Neo", "Fira Code", "JetBrains Mono"]);
  });

  it("recognizes bundled and generic fonts without canvas", () => {
    expect(isFontAvailable("Inter Variable")).toBe(true);
    expect(isFontAvailable("monospace")).toBe(true);
    expect(isFontAvailable("system-ui")).toBe(true);
  });

  it("finds curated presets case-insensitively", () => {
    expect(findFontPreset("sans", "inter variable")?.label).toBe("Inter");
    expect(findFontPreset("code", "jetbrains mono")?.family).toBe("JetBrains Mono");
    expect(findFontPreset("code", "Nonexistent")).toBeUndefined();
  });
});

describe("font size pixel helpers", () => {
  it("computes interface and code sizes matching base.css scale", () => {
    expect(FONT_SIZE_STEPS.map(interfaceFontSizePx)).toEqual([13, 14, 15, 16]);
    expect(codeFontSizePx("md", "md")).toBe(12);
    expect(codeFontSizePx("sm", "sm")).toBe(10);
    expect(codeFontSizePx("xl", "xl")).toBe(16);
  });
});

describe("TypographyPreview", () => {
  it("renders live specimen metrics reflecting current font size steps", () => {
    fontController.setSize("lg");
    fontController.setCodeSize("xl");
    const html = renderToStaticMarkup(<TypographyPreview />);
    expect(html).toContain('data-typography-preview=""');
    expect(html).toContain("15px");
    expect(html).toContain("15px");
    expect(html).toContain("0O1lI");
  });
});

describe("FontSizeSteps", () => {
  it("renders four visual step radios and marks the selected step", () => {
    const html = renderToStaticMarkup(
      <FontSizeSteps
        slot="codeSize"
        label="Code size"
        value="lg"
        interfaceSize="md"
        onChange={() => {}}
      />,
    );
    expect(html).toContain('role="radiogroup"');
    for (const step of FONT_SIZE_STEPS) {
      expect(html).toContain(`data-font-size-step="${step}"`);
    }
    expect(html).toMatch(/aria-checked="true"[^>]*data-font-size-step="lg"/);
    expect(html).toContain("13px (+1)");
  });
});

describe("FontFamilyPicker", () => {
  it("displays bundled preset label and opens stack chips for multi-font values", () => {
    const presetHtml = renderToStaticMarkup(
      <FontFamilyPicker
        slot="sans"
        title="Interface font"
        value="Inter Variable"
        onChange={() => {}}
      />,
    );
    expect(presetHtml).toContain('data-font-trigger="sans"');
    expect(presetHtml).toContain(">Inter<");
    expect(presetHtml).not.toContain('data-font-stack-panel="sans"');

    const stackHtml = renderToStaticMarkup(
      <FontFamilyPicker
        slot="code"
        title="Code font"
        value="JetBrains Mono, PingFang SC"
        onChange={() => {}}
      />,
    );
    expect(stackHtml).toContain('data-font-stack-panel="code"');
    expect(stackHtml).toContain(">JetBrains Mono<");
    expect(stackHtml).toContain(">PingFang SC<");
  });
});
