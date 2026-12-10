import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { FONT_SIZE_DELTA, FONT_SIZE_STEPS, type FontSizeStep } from "./fonts.ts";

// 字号设置靠 base.css 里的刻度表(<html data-font-size>)换掉整套字号;组件里写死的 px 不会跟着变。
// 这里核对两件事:四档的表都写全、和 fonts.ts 的增量一致;其它样式文件不再写死字号/行高,也不在局部改写字号 token。
// 样式文件按原文读(vitest 里 import CSS 拿不到源码)
const SRC = fileURLToPath(new URL("..", import.meta.url));
const STYLES: Record<string, string> = Object.fromEntries(
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".css"))
    .map((path) => [path.split(sep).join("/"), readFileSync(join(SRC, path), "utf8")]),
);
const BASE = STYLES["theme/base.css"] ?? "";

const SCALE_VARS = ["--fs-1", "--fs-2", "--fs-3", "--fs-4", "--fs-5", "--fs-6", "--fs-7", "--fs-8"];

/** 取一个选择器的声明块(第一处)。 */
function block(selector: string): string {
  const start = BASE.indexOf(`\n${selector} {`);
  if (start === -1) return "";
  const open = BASE.indexOf("{", start);
  return BASE.slice(open + 1, BASE.indexOf("\n}", open));
}

function pxOf(body: string, name: string): number | undefined {
  const match = new RegExp(`^\\s*${name}:\\s*(-?\\d+)px;`, "m").exec(body);
  return match === null ? undefined : Number(match[1]);
}

const fontSizeBlock = (step: FontSizeStep) =>
  step === "md" ? block(":root") : block(`:root[data-font-size="${step}"]`);

describe("font scale tables", () => {
  it("reads base.css", () => {
    expect(BASE).toContain("--fs-1");
  });

  it.each(FONT_SIZE_STEPS)("defines the whole scale for the %s step", (step) => {
    const body = fontSizeBlock(step);
    const values = SCALE_VARS.map((name) => pxOf(body, name));
    expect(values.every((value) => value !== undefined)).toBe(true);
    const sizes = values as number[];
    // 刻度只增不减,最小 10px
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeGreaterThanOrEqual(sizes[i - 1]!);
    expect(sizes[0]).toBeGreaterThanOrEqual(10);
    // 终端字号按 --fs-4 推(fonts.ts 的 terminalFontSize)
    expect(pxOf(body, "--fs-4")).toBe(13 + FONT_SIZE_DELTA[step]);
    expect(pxOf(body, "--control-grow")).toBeGreaterThanOrEqual(0);
  });

  it("keeps the default step equal to the original sizes", () => {
    expect(SCALE_VARS.map((name) => pxOf(block(":root"), name))).toEqual([
      10, 11, 12, 13, 14, 16, 20, 28,
    ]);
    expect(pxOf(block(":root"), "--control-grow")).toBe(0);
  });

  it.each(FONT_SIZE_STEPS)("uses the shared delta for the %s code step", (step) => {
    const body = step === "md" ? block(":root") : block(`:root[data-code-size="${step}"]`);
    expect(pxOf(body, "--code-delta")).toBe(FONT_SIZE_DELTA[step]);
  });
});

describe("stylesheets", () => {
  // 固定尺寸图标里的首字母跟图标走,不跟字号设置
  const ALLOWED = new Set(["icons/ProviderIcon.module.css"]);
  const others = Object.entries(STYLES).filter(([path]) => path !== "theme/base.css");

  it("finds the stylesheets", () => {
    expect(others.length).toBeGreaterThan(20);
  });

  it("does not hard-code font sizes or line heights in px", () => {
    const offenders = others
      .filter(([path]) => !ALLOWED.has(path))
      .flatMap(([path, css]) =>
        css
          .split("\n")
          .map((line, index) => ({ line: line.trim(), at: `${path}:${index + 1}` }))
          .filter(({ line }) => /^(font-size|line-height):\s*\d+(\.\d+)?px\s*;/.test(line))
          .map(({ at, line }) => `${at} ${line}`),
      );
    expect(offenders).toEqual([]);
  });

  it("does not override the font tokens locally (use data-density instead)", () => {
    const offenders = others.flatMap(([path, css]) =>
      css
        .split("\n")
        .filter((line) =>
          /^\s*--(font-size-[\w-]+|leading-[\w-]+|fs-\d+|code-delta|control-grow):/.test(line),
        )
        .map((line) => `${path} ${line.trim()}`),
    );
    expect(offenders).toEqual([]);
  });
});
