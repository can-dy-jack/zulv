import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { Markdown } from "./Markdown.tsx";

const render = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe("Markdown", () => {
  it("renders common formatting and GFM", () => {
    const html = render("**bold** and `code`\n\n- a\n- b\n\n| h |\n| - |\n| v |\n\n~~gone~~");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<li>a</li>");
    expect(html).toContain("<table>");
    expect(html).toContain("<del>gone</del>");
  });

  it("opens links in a new tab without leaking the opener", () => {
    const html = render("[x](https://example.com)");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("escapes raw HTML instead of rendering it", () => {
    const html = render('<script>alert(1)</script><b onclick="x()">hi</b>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b ");
  });

  it("neutralizes javascript: links", () => {
    expect(render("[x](javascript:alert(1))")).not.toContain("javascript:");
  });

  it("does not load remote images", () => {
    const html = render("![logo](https://example.com/a.png)");
    expect(html).not.toContain("<img");
    expect(html).toContain("logo");
  });

  it("highlights fenced code blocks that name a language", () => {
    const html = render("```ts\nconst x: number = 1;\n```");
    expect(html).toContain("language-ts");
    expect(html).toContain("hljs-keyword");
  });

  it("wraps fenced code in a block with a header (language, wrap, download, copy)", () => {
    const html = render("```ts\nconst x = 1;\n```");
    expect(html).toContain(">ts</span>");
    expect(html).toContain("<pre");
    expect(html.match(/<button/g)).toHaveLength(3);
  });

  it("shows the file name from the fence info string in the header", () => {
    expect(render('```ts title="src/main.ts"\nconst x = 1;\n```')).toContain(
      'data-file="src/main.ts"',
    );
    expect(render("```ts [docs/read me.md]\nconst x = 1;\n```")).toContain(
      'data-file="docs/read me.md"',
    );
    expect(render("```ts\nconst x = 1;\n```")).not.toContain("data-file");
    expect(render("```ts {1,3-4}\nconst x = 1;\n```")).not.toContain("data-file");
  });

  it("marks the download button with a translated label", () => {
    expect(render("```ts\nconst x = 1;\n```")).toContain('aria-label="Download"');
  });

  it("puts the language icon in front of the language name", () => {
    expect(render("```ts\nconst x = 1;\n```")).toContain('data-language="typescript"');
    expect(render("```py\nprint(1)\n```")).toContain('data-language="python"');
  });

  it("shows no icon for a language it does not know", () => {
    expect(render("```nonsense-lang\nfoo bar\n```")).not.toContain("data-language=");
    expect(render("```\nconst x = 1;\n```")).not.toContain("data-language=");
  });

  it("leaves unknown or unlabeled code blocks unhighlighted without failing", () => {
    expect(render("```nonsense-lang\nfoo bar\n```")).toContain("foo bar");
    expect(render("```\nconst x = 1;\n```")).not.toContain("hljs-keyword");
  });

  it("escapes code content", () => {
    expect(render("```html\n<script>alert(1)</script>\n```")).not.toContain("<script>");
  });
});
