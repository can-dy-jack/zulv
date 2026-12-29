import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { Markdown } from "./Markdown.tsx";
import { FileLinkContext } from "../panels/fileLinks.ts";

const render = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe("Markdown", () => {
  it("renders common formatting and GFM", () => {
    const html = render("**bold** and `code`\n\n- a\n- b\n\n| h |\n| - |\n| v |\n\n~~gone~~");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<li>a</li>");
    expect(html).toContain('<div class="md-table"><table>');
    expect(html).toContain('aria-label="Copy table"');
    expect(html).toContain("<del>gone</del>");
  });

  describe("inline extras (==mark==, ++ins++, ^sup^)", () => {
    const body = (text: string) => /<p>([\s\S]*?)<\/p>/.exec(render(text))?.[1];

    it("renders mark, ins and sup", () => {
      expect(body("a ==hi== b")).toBe("a <mark>hi</mark> b");
      expect(body("a ++new++ b")).toBe("a <ins>new</ins> b");
      expect(body("x^2^ + y^n^")).toBe("x<sup>2</sup> + y<sup>n</sup>");
    });

    it("works next to CJK text without spaces", () => {
      expect(body("这是==高亮==文字")).toBe("这是<mark>高亮</mark>文字");
    });

    it("pairs across formatting and nests", () => {
      expect(body("==**bold** text==")).toBe("<mark><strong>bold</strong> text</mark>");
      expect(body("==a ++b++ c==")).toBe("<mark>a <ins>b</ins> c</mark>");
      expect(body("[==link text==](https://example.com)")).toContain("<mark>link text</mark>");
    });

    it("leaves code and unmatched markers alone", () => {
      expect(body("`==code==`")).toBe("<code>==code==</code>");
      expect(render("```\n==a==\n```")).not.toContain("<mark>");
      expect(body("==open only")).toBe("==open only");
      expect(body("close only==")).toBe("close only==");
      expect(body("== spaced ==")).toBe("== spaced ==");
      expect(body("====")).toBe("====");
    });

    it("does not misfire on ordinary text", () => {
      expect(body("C++ and C++")).toBe("C++ and C++");
      expect(body("if a==b and c==d")).toBe("if a==b and c==d");
      expect(body("2 ^ 3 ^ 4")).toBe("2 ^ 3 ^ 4");
      expect(body("[^a] and [^b]")).toBe("[^a] and [^b]");
    });

    it("keeps footnote references working", () => {
      const html = render("see[^1] and x^2^\n\n[^1]: n");
      expect(html).toContain("<sup>2</sup>");
      expect(html).toContain("data-footnote-ref");
    });
  });

  describe("callouts (> [!NOTE])", () => {
    it("renders each type as a titled callout without the marker line", () => {
      const labels = {
        note: "Note",
        tip: "Tip",
        important: "Important",
        warning: "Warning",
        caution: "Caution",
      };
      for (const [type, label] of Object.entries(labels)) {
        const html = render(`> [!${type.toUpperCase()}]\n> body **bold**`);
        expect(html).toContain(`data-callout="${type}"`);
        expect(html).toContain('role="note"');
        expect(html).toContain(label);
        expect(html).toContain("<strong>bold</strong>");
        expect(html).not.toContain("[!");
        expect(html).not.toContain("<blockquote");
      }
    });

    it("is case-insensitive and accepts content in following paragraphs and blocks", () => {
      const html = render("> [!tip]\n>\n> first\n>\n> - a\n> - b");
      expect(html).toContain('data-callout="tip"');
      expect(html).toContain("<p>first</p>");
      expect(html).toContain("<li>a</li>");
    });

    it("keeps ordinary quotes and unknown or inline markers as blockquotes", () => {
      for (const source of [
        "> plain quote",
        "> [!UNKNOWN]\n> x",
        "> [!NOTE] same line",
        "> text\n> [!NOTE]\n> x",
      ]) {
        const html = render(source);
        expect(html).toContain("<blockquote");
        expect(html).not.toContain("data-callout");
      }
    });

    it("works inside lists and nests inline extras", () => {
      const html = render("- item\n\n  > [!WARNING]\n  > ==careful==");
      expect(html).toContain('data-callout="warning"');
      expect(html).toContain("<mark>careful</mark>");
    });
  });

  it("opens links in a new tab without leaking the opener", () => {
    const html = render("[x](https://example.com)");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("marks external links with an icon but not in-page anchors", () => {
    expect(render("[x](https://example.com)")).toContain(
      'class="lucide lucide-external-link md-external"',
    );
    expect(render("see[^1]\n\n[^1]: the note")).not.toContain("md-external");
  });

  it("marks the favicon so links starting with formatting are not treated as image links", () => {
    const html = render("[`code` docs](https://example.com)");
    expect(html).toMatch(/<a [^>]*><img [^>]*data-link-icon/);
  });

  it("renders links whose text differs from the address with a tooltip trigger", () => {
    const html = render("[docs](https://example.com/a?b=1) and <https://example.com>");
    expect(html).toContain('data-state="closed"');
    expect(html.match(/data-state="closed"/g)).toHaveLength(1);
  });

  it("keeps footnote anchors as in-page links instead of opening a tab", () => {
    const html = render("see[^1]\n\n[^1]: the note");
    const ref = /<a [^>]*href="#user-content-[\w-]*fn-1"[^>]*>/.exec(html)?.[0] ?? "";
    const backref = /<a [^>]*href="#user-content-[\w-]*fnref-1"[^>]*>/.exec(html)?.[0] ?? "";
    expect(ref).not.toBe("");
    expect(backref).not.toBe("");
    for (const tag of [ref, backref]) {
      expect(tag).not.toContain("target=");
      expect(tag).not.toContain("rel=");
    }
    // 外部链接仍然新开标签
    const external = /<a [^>]*href="https:\/\/example\.com"[^>]*>/.exec(
      render("[x](https://example.com)\n\nsee[^1]\n\n[^1]: n"),
    )?.[0];
    expect(external).toContain('target="_blank"');
  });

  it("gives each message its own footnote ids so anchors never collide", () => {
    const source = "see[^1]\n\n[^1]: the note";
    const html = renderToStaticMarkup(
      <>
        <Markdown text={source} />
        <Markdown text={source} />
      </>,
    );
    // 标题的 id(footnote-label)是 mdast-util-to-hast 写死的,aria-describedby 也指向它,不在此列
    const ids = [...html.matchAll(/ id="([^"]+)"/g)]
      .map((m) => m[1]!)
      .filter((id) => id !== "footnote-label");
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
    const hrefs = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!);
    for (const href of hrefs) expect(ids).toContain(href);
  });

  it("localizes the footnote labels", () => {
    const html = render("see[^1]\n\n[^1]: n");
    expect(html).toContain("Footnotes");
    expect(html).toContain('aria-label="Back to reference 1"');
  });

  it("escapes raw HTML instead of rendering it", () => {
    const html = render('<script>alert(1)</script><b onclick="x()">hi</b>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b ");
  });

  describe("whitelisted raw HTML (<details>, <kbd>, ...)", () => {
    it("renders details/summary with markdown content after the blank line", () => {
      const html = render(
        "<details>\n<summary>More info</summary>\n\nhidden **bold** text\n\n- a\n- b\n\n</details>",
      );
      expect(html).toContain("<details>");
      expect(html).toContain("<summary>More info</summary>");
      expect(html).toContain("<strong>bold</strong>");
      expect(html).toContain("<li>a</li>");
      expect(html).toContain("</details>");
      expect(html).not.toContain("&lt;");
    });

    it("supports open, one-line summary and case-insensitive tags", () => {
      expect(render("<details open><summary>S</summary>\n\nbody\n\n</details>")).toContain(
        "<details open=",
      );
      expect(render("<DETAILS><SUMMARY>S</SUMMARY>\n\nbody\n\n</DETAILS>")).toContain(
        "<summary>S</summary>",
      );
    });

    it("renders inline kbd, mark, sub, sup and br", () => {
      const html = render(
        "press <kbd>Ctrl</kbd>+<kbd>C</kbd>, <mark>hi</mark> H<sub>2</sub>O x<sup>2</sup><br>next",
      );
      expect(html).toContain("<kbd>Ctrl</kbd>+<kbd>C</kbd>");
      expect(html).toContain("<mark>hi</mark>");
      expect(html).toContain("H<sub>2</sub>O");
      expect(html).toContain("x<sup>2</sup>");
      expect(html).toContain("<br/>");
    });

    it("nests with markdown inside inline tags and keeps code literal", () => {
      expect(render("<kbd>**⌘**</kbd>")).toContain("<kbd><strong>⌘</strong></kbd>");
      const code = render("`<kbd>x</kbd>`");
      expect(code).toContain("&lt;kbd&gt;");
      expect(code).not.toContain("<kbd>");
    });

    it("never passes attributes through", () => {
      for (const source of [
        '<details onclick="x()"><summary>S</summary>\n\nb\n\n</details>',
        '<kbd class="x" onmouseover="y()">K</kbd>',
        "<summary open>S</summary>",
        "<kbd open>K</kbd>",
      ]) {
        const html = render(source);
        // 属性只会出现在被转义的文字里,不会出现在真正的标签里
        expect(html).not.toMatch(/<[^>]*(onclick|onmouseover)/);
        expect(html).not.toContain("<kbd ");
        expect(html).not.toContain("<details ");
        expect(html).not.toContain("<summary open");
      }
    });

    it("keeps other tags and unmatched whitelisted tags escaped", () => {
      const other = render(
        '<div onclick="x()">a</div><script>alert(1)</script><img src=x onerror=y()>',
      );
      expect(other.replace('<div class="markdown">', "")).not.toMatch(/<(div|script|img)[ >]/);
      expect(other).toContain("&lt;div");
      // 流式输出时还没写完的 <details> 先按文字显示
      const open = render("<details>\n<summary>S</summary>\n\nstill writing");
      expect(open).not.toContain("<details>");
      expect(open).toContain("&lt;details&gt;");
      expect(render("a </kbd> b <kbd>c")).not.toContain("<kbd>");
    });

    it("works inside lists and quotes", () => {
      const html = render(
        "- item\n\n  <details>\n  <summary>S</summary>\n\n  body\n\n  </details>\n\n> <kbd>Esc</kbd>",
      );
      expect(html).toContain("<summary>S</summary>");
      expect(html).toContain("<kbd>Esc</kbd>");
    });
  });

  it("neutralizes javascript: links", () => {
    expect(render("[x](javascript:alert(1))")).not.toContain("javascript:");
  });

  it("renders images lazily and without sending a referrer", () => {
    const html = render("![logo](https://example.com/a.png)");
    expect(html).toContain("<img");
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).toContain('alt="logo"');
    expect(html).toContain('loading="lazy"');
    expect(html).toMatch(/referrerpolicy="no-referrer"/i);
  });

  it("marks images as gallery triggers (keyboard reachable)", () => {
    const html = render("![logo](https://example.com/a.png)");
    expect(html).toContain("data-gallery");
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
  });

  it("turns local files and images into side panel links", () => {
    const html = renderToStaticMarkup(
      <FileLinkContext.Provider value={{ cwd: "/repo", open: () => {} }}>
        <Markdown
          text={[
            "[shot.png](file:///home/u/my%20shots/shot.png)",
            "![diagram](docs/a.png)",
            "![](/repo/b.png)",
            "[secret](file:///home/u/.ssh/config)",
          ].join("\n\n")}
        />
      </FileLinkContext.Provider>,
    );
    expect(html).toContain('data-file-link="/home/u/my shots/shot.png"');
    expect(html).toContain('data-file-link="docs/a.png"');
    expect(html).toContain('data-file-link="b.png"');
    expect(html).toContain("<span>secret</span>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("file://");
  });

  it("never writes a local address into the page without a side panel", () => {
    const html = render("[a](file:///home/u/a.ts) ![b](file:///home/u/b.png)");
    expect(html).not.toContain("file://");
    expect(html).not.toContain("<a");
    expect(html).not.toContain("<img");
  });

  it("falls back to the alt placeholder for dangerous image urls", () => {
    const html = render("![x](javascript:alert(1))");
    expect(html).not.toContain("<img");
    expect(html).toContain("md-image-alt");
    expect(html).toContain("x");
  });

  it("shows a mermaid fence as a plain code block until the diagram is ready", () => {
    const html = render("```mermaid\ngraph TD\n  A --> B\n```");
    expect(html).toContain("language-mermaid");
    expect(html).toContain("graph TD");
    expect(html).not.toContain("<svg id=");
  });

  it("highlights fenced code blocks that name a language", () => {
    const html = render("```ts\nconst x: number = 1;\n```");
    expect(html).toContain("language-ts");
    expect(html).toContain("hljs-keyword");
  });

  it("wraps fenced code in a block with a header (language, wrap, copy)", () => {
    const html = render("```ts\nconst x = 1;\n```");
    expect(html).toContain(">ts</span>");
    expect(html).toContain("<pre");
    expect(html.match(/<button/g)).toHaveLength(2);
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

  it("does not offer a download button on plain code blocks", () => {
    expect(render("```ts\nconst x = 1;\n```")).not.toContain('aria-label="Download');
  });

  it("shows line numbers in a gutter by default (全局偏好,设置 → 外观可关)", () => {
    const html = render("```ts\nline1\nline2\n```");
    expect(html).toContain("data-gutter");
    expect(html).toContain("<span>1</span><span>2</span>");
    // 测试环境没有 window,走默认偏好:开启
    expect(html).toContain('data-lines="true"');
    // 短代码块不折叠
    expect(html).not.toContain("data-collapsed");
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it("collapses long code blocks and only renders the visible line numbers", () => {
    const long =
      "```ts\n" + Array.from({ length: 30 }, (_, i) => `// ${i + 1}`).join("\n") + "\n```";
    const html = render(long);
    expect(html).toContain("data-collapsed");
    // 折叠按钮(展开)出现
    expect(html.match(/<button/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Expand"');
    // 行号只渲染前 20 行
    expect(html).toContain("<span>20</span>");
    expect(html).not.toContain("<span>21</span>");
  });

  it("paints line backgrounds for ranges in the fence info string", () => {
    const html = render("```ts {1,3-4}\na\nb\nc\nd\ne\n```");
    expect(html).toContain("background-image:");
    expect(html).toContain("accent-subtle");
    // 第 1 行和合并后的第 3-4 行:padding-top 10px + (行号-1)*1.5em
    expect(html).toContain("calc(10px + 0em)");
    expect(html).toContain("calc(10px + 3em)");
    expect(html).not.toContain("calc(10px + 1.5em)");
  });

  it("paints added/removed line backgrounds for diff blocks", () => {
    const html = render("```diff\n--- a/f.ts\n+++ b/f.ts\n@@\n keep\n-old\n+new\n```");
    expect(html).toContain("--line-added");
    expect(html).toContain("--line-removed");
  });

  it("renders no line backgrounds without ranges or language", () => {
    expect(render("```ts\na\nb\n```")).not.toContain("background-image:");
  });

  it("puts the language icon in front of the language name", () => {
    expect(render("```ts\nconst x = 1;\n```")).toContain('data-language="typescript"');
    expect(render("```py\nprint(1)\n```")).toContain('data-language="python"');
  });

  it("shows no icon for a language it does not know, but plain text gets one", () => {
    expect(render("```nonsense-lang\nfoo bar\n```")).not.toContain("data-language=");
    // 没写语言算纯文本:有 text 图标,语言名还是翻译过的"文本"
    expect(render("```\nconst x = 1;\n```")).toContain('data-language="text"');
    expect(render("```\nconst x = 1;\n```")).toContain(">text</span>");
  });

  it("leaves unknown or unlabeled code blocks unhighlighted without failing", () => {
    expect(render("```nonsense-lang\nfoo bar\n```")).toContain("foo bar");
    expect(render("```\nconst x = 1;\n```")).not.toContain("hljs-keyword");
  });

  it("escapes code content", () => {
    expect(render("```html\n<script>alert(1)</script>\n```")).not.toContain("<script>");
  });
});
