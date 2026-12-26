import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { MarkdownBlock } from "./Markdown.tsx";
import { isClosedCodeFence, splitMarkdownBlocks } from "./markdownBlocks.ts";

// 顶层块之间的空白在渲染结果里会合并。
// 图片的 preload 是 React 服务端渲染加的,提到每次渲染输出的最前面,按块渲染时位置就不同;客户端没有,比较时去掉
const html = (source: string) =>
  renderToStaticMarkup(<MarkdownBlock text={source} live={false} idPrefix="user-content-" />)
    .replace(/<link rel="preload"[^>]*>/g, "")
    .replace(/>\s+</g, "><")
    .trim();

describe("splitMarkdownBlocks", () => {
  it.each([
    "# Title\n\nFirst paragraph with `code` and **bold**.\n\nSecond [link](https://example.com).",
    "# Setup\n\n# Setup\n\n## Other",
    "> Setup\n> ===\n\n> Setup\n> ===",
    "# onetwo\n\none\ntwo\n===",
    "# Setup\n\npara\n\n- a\n\n  ```\n  b\nx\n\nSetup\n===\n",
    "Setup\n===\n\n> ## **Setup**\n\n- # [Setup](https://example.com)\n\n```sh\n# Setup\n```",
    "- one\n- two\n\n- loose three\n\n  continued\n\nAfter the list.",
    "1. first\n\n2. second\n\nText\n\n3) restarted",
    "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter\n\n~~~\nx\n\n~~~~\n\ny\n~~~\n\nend",
    "> quote\n\n> another quote\n\n> [!NOTE]\n> alert",
    "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.",
    "para\n\n    indented code\n\nnext",
    "Setext\n===\n\nnext\n---\n\n- [ ] task\n- [x] done",
    "- a\n\n  ```\n  x\n\n```\n\nb",
    "- a\n\n  ```\n  x\n\ny\n\n  ```\n\nb",
    "```a``` is inline.\n\nprose\n\n```\none\n\ntwo\n```\n\nafter",
  ])("renders each block as the whole text renders it, at every streamed prefix: %j", (text) => {
    for (let end = 0; end <= text.length; end++) {
      const source = text.slice(0, end);
      const blocks = splitMarkdownBlocks(source) ?? [source];
      expect(blocks.join("")).toBe(source);
      expect(blocks.map(html).join("")).toBe(html(source));
    }
  });

  it("splits only between closed blocks", () => {
    expect(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf")).toEqual([
      "a\n\n",
      "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
      "f",
    ]);
    expect(splitMarkdownBlocks("a\n\n---\n\nb")).toEqual(["a\n\n", "---\n\n", "b"]);
  });

  it.each([
    "[ref]\n\n[ref]: /later",
    "a[^x]\n\n[^x]: note",
    "<details>\n\nbody\n\n</details>",
    ":::note\n\ncontent\n\n:::",
    "$$\na\n\nb\n$$",
    "a\r\n\r\nb",
  ])("keeps text with document-wide syntax whole: %j", (text) => {
    expect(splitMarkdownBlocks(text)).toBeNull();
  });
});

describe("isClosedCodeFence", () => {
  it("is true once the closing fence has been written", () => {
    expect(isClosedCodeFence("```ts\nfoo\n```", "foo\n")).toBe(true);
    expect(isClosedCodeFence("~~~\nfoo\n\nbar\n~~~~", "foo\n\nbar\n")).toBe(true);
  });

  it("is false while the fence is still open", () => {
    expect(isClosedCodeFence("```ts\nfoo", "foo\n")).toBe(false);
    expect(isClosedCodeFence("```ts\nfoo\n``", "foo\n``\n")).toBe(false);
    expect(isClosedCodeFence("```ts\n", "")).toBe(false);
  });
});
