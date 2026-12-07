import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { MarkdownBlock } from "./Markdown.tsx";
import { normalizeMathDelimiters } from "./plugins/mathDelimiters.ts";
import * as math from "./plugins/mathPlugins.ts";

const render = (text: string) =>
  renderToStaticMarkup(
    <MarkdownBlock text={normalizeMathDelimiters(text)} live={false} idPrefix="p-" math={math} />,
  );

describe("math rendering", () => {
  it("renders inline math from $…$ and \\(…\\) without display mode", () => {
    for (const source of ["设 $x^2$ 成立", "设 \\(x^2\\) 成立"]) {
      const html = render(source);
      expect(html).toContain('class="katex"');
      expect(html).not.toContain("katex-display");
      expect(html).toContain("设 ");
      expect(html).toContain(" 成立");
    }
  });

  it("renders block math from $$…$$ and \\[…\\] in display mode", () => {
    for (const source of [
      "$$\nE = mc^2\n$$",
      "\\[\nE = mc^2\n\\]",
      "前文\n\\[ E = mc^2 \\]\n后文",
    ]) {
      const html = render(source);
      expect(html).toContain("katex-display");
    }
  });

  it("keeps the LaTeX source in an annotation for copying", () => {
    expect(render("$x_1+y$")).toContain('encoding="application/x-tex">x_1+y</annotation>');
  });

  it("shows broken LaTeX as colored source instead of throwing", () => {
    const html = render("$\\frac{1$");
    expect(html).toContain("katex-error");
    expect(html).toContain("var(--danger)");
  });

  it("does not render math inside code, and money stays text", () => {
    const code = render("`$x$` and\n\n```\n$$\ny\n$$\n```");
    expect(code).not.toContain("katex");
    const money = render("这个 $5 那个 $10,US$5 to US$10");
    expect(money).not.toContain("katex");
    expect(money).toContain("$5");
  });

  it("works with other extensions around it", () => {
    const html = render("==高亮 $a$==\n\n> [!NOTE]\n> 公式 \\(b\\)\n\n- 列表 $c$");
    expect(html).toContain("<mark>");
    expect(html).toContain('data-callout="note"');
    expect(html.match(/class="katex"/g)).toHaveLength(3);
  });

  it("leaves single-dollar text alone when math is not loaded", () => {
    const html = renderToStaticMarkup(
      <MarkdownBlock text="设 $x$ 成立" live={false} idPrefix="p-" />,
    );
    expect(html).not.toContain("katex");
    expect(html).toContain("$x$");
  });
});
