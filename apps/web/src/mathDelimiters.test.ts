import { describe, expect, it } from "vite-plus/test";
import { normalizeMathDelimiters as n } from "./mathDelimiters.ts";

describe("normalizeMathDelimiters", () => {
  it("converts \\( \\) and single-dollar math to inline $$", () => {
    expect(n("设 \\(x^2\\) 与 $y_1$ 相等")).toBe("设 $$x^2$$ 与 $$y_1$$ 相等");
    expect(n("$a+b$")).toBe("$$a+b$$");
  });

  it("turns a standalone \\[ \\] into a $$ block and keeps its prefix", () => {
    expect(n("\\[\nE = mc^2\n\\]")).toBe("$$\nE = mc^2\n$$");
    expect(n("\\[ E = mc^2 \\]")).toBe("$$\nE = mc^2\n$$");
    expect(n("> \\[\n> a\n> b\n> \\]")).toBe("> $$\n> a\n> b\n> $$");
    expect(n("  \\[x\\]")).toBe("  $$\n  x\n  $$");
  });

  it("falls back to inline when \\[ \\] sits inside a sentence", () => {
    expect(n("见 \\[x+1\\] 即可")).toBe("见 $$x+1$$ 即可");
  });

  it("keeps existing $$ math untouched, including inner single dollars", () => {
    expect(n("$$\na $ b\n$$")).toBe("$$\na $ b\n$$");
    expect(n("行内 $$x$$ 公式")).toBe("行内 $$x$$ 公式");
  });

  it("does not treat money as math", () => {
    for (const text of [
      "这个 $5 那个 $10",
      "costs $5 and $10 total",
      "US$5 to US$10",
      "just $ alone",
      "a $ b $ c",
    ])
      expect(n(text)).toBe(text);
  });

  it("does not pair money with later math or reach across code spans", () => {
    expect(n("金额 $5 和 $10 不是公式;`$代码里的$` 不处理")).toBe(
      "金额 $5 和 $10 不是公式;`$代码里的$` 不处理",
    );
    expect(n("$5 and $10, then $x$")).toBe("$5 and $10, then $$x$$");
    expect(n("$a `b` c$")).toBe("$a `b` c$");
  });

  it("only lets a $$ fence swallow following blocks when it starts a line", () => {
    expect(n("前缀($$ 没有收尾):\n\n$$\ny\n$$\n\n\\(z\\)")).toBe(
      "前缀($$ 没有收尾):\n\n$$\ny\n$$\n\n$$z$$",
    );
  });

  it("respects escapes", () => {
    expect(n("price \\$5 and \\$6")).toBe("price \\$5 and \\$6");
    expect(n("$a\\$b$")).toBe("$$a\\$b$$");
  });

  it("leaves code spans and fences alone", () => {
    expect(n("`$x$ and \\(y\\)`")).toBe("`$x$ and \\(y\\)`");
    expect(n("``a ` $x$``")).toBe("``a ` $x$``");
    expect(n("```\n$x$ \\(y\\)\n```")).toBe("```\n$x$ \\(y\\)\n```");
    expect(n("~~~\n\\[x\\]\n~~~\n$z$")).toBe("~~~\n\\[x\\]\n~~~\n$$z$$");
  });

  it("never pairs across a blank line or a line break for single $", () => {
    expect(n("$a\n\nb$")).toBe("$a\n\nb$");
    expect(n("\\(a\n\nb\\)")).toBe("\\(a\n\nb\\)");
    expect(n("$a\nb$")).toBe("$a\nb$");
  });

  it("returns plain text unchanged", () => {
    expect(n("no math here")).toBe("no math here");
  });
});
