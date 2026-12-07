import { describe, expect, it } from "vite-plus/test";
import { splitMarkdownBlocks } from "../markdown/markdownBlocks.ts";
import { MARKDOWN_PREVIEW_FULL, MARKDOWN_PREVIEW_STREAMING } from "./markdownPreviewSample.ts";

// 预览页的示例文档必须覆盖所有已支持的语法;新增渲染支持时同步补这里。
describe("markdown preview samples", () => {
  it("full sample covers every supported syntax and takes the whole-document path", () => {
    const fragments = [
      "# H1",
      "###### H6",
      "=========",
      "**粗体**",
      "~~删除线~~",
      "==高亮==",
      "++插入++",
      "x^2^",
      "`行内代码`",
      "[普通链接](https://example.com)",
      "www.example.com",
      "![应用图标](/favicon-32x32.png)",
      "![这张图加载失败,显示 alt](https://example.com/logo.png)",
      "- [ ]",
      "- [x]",
      "> [!NOTE]",
      "> [!CAUTION]",
      "> [!UNKNOWN]",
      "> >",
      "---",
      "| :----- |",
      '```ts title="src/main.ts"',
      "```ts [docs/read me.md]",
      "```nonsense-lang",
      "~~~python",
      "[^1]:",
      "[参考链接]:",
      "<div",
      "<details>",
      "<details open>",
      "<kbd>⌘</kbd>",
      "```mermaid\ngraph TD",
      "```mermaid\nsequenceDiagram",
      "$E=mc^2$",
      "\\(\\sum",
      "$$\n\\int",
      "\\[\n",
      ":::",
      "长代码块",
      "{1,3-4}",
      "```diff",
    ];
    for (const fragment of fragments) expect(MARKDOWN_PREVIEW_FULL).toContain(fragment);
    // 含跨块语法,切块函数返回 null,渲染时整篇走单块路径
    expect(splitMarkdownBlocks(MARKDOWN_PREVIEW_FULL)).toBeNull();
  });

  it("streaming sample stays splittable so the block-by-block path is exercised", () => {
    const blocks = splitMarkdownBlocks(MARKDOWN_PREVIEW_STREAMING);
    expect(blocks).not.toBeNull();
    expect(blocks ?? []).not.toHaveLength(0);
    expect((blocks ?? []).join("")).toBe(MARKDOWN_PREVIEW_STREAMING);
    expect((blocks ?? []).length).toBeGreaterThan(1);
    const fragments = [
      '```ts title="src/app.ts"',
      "==mark== ++ins++ x^2^ 公式 $a^2+b^2=c^2$",
      "```py [script.py]",
      "```unknown-lang",
      "- [ ]",
      "| h1 |",
      "> >",
      "长代码块",
      "{2}",
      "```diff",
    ];
    for (const fragment of fragments) expect(MARKDOWN_PREVIEW_STREAMING).toContain(fragment);
  });
});
