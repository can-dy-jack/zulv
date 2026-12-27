import { describe, expect, it } from "vite-plus/test";
import { cleanPrompt, countPromptWords, promptTokens } from "./promptWords.ts";

// 测试里按空格以外的整段当一个词;真正的中文分词在服务端测
const whole = (run: string) => [run];

describe("cleanPrompt", () => {
  it("drops code blocks, links, mentions, paths and slash commands", () => {
    const text = [
      '/review 看下 @apps/web/src/App.tsx 和 @"my notes.md"',
      "文档 https://example.com/a/b，改 src/usage/query.ts 和 /Users/me/repo/x",
      "```ts\nconst secretInsideFence = 1;\n```",
      "```\nunclosed fence",
    ].join("\n");
    const cleaned = cleanPrompt(text);
    for (const gone of ["review", "App", "notes", "example", "query", "repo", "secret", "unclosed"])
      expect(cleaned).not.toContain(gone);
    for (const kept of ["看下", "文档", "改"]) expect(cleaned).toContain(kept);
  });

  it("keeps slashes that are not paths", () => {
    expect(promptTokens("CI/CD 和 前端/后端", whole)).toEqual(["CI", "CD", "前端", "后端"]);
  });
});

describe("promptTokens", () => {
  it("skips stop words, single characters and numbers", () => {
    expect(promptTokens("帮我 改 the Button in 2024, don’t break node.js or C++", whole)).toEqual([
      "Button",
      "break",
      "node.js",
      "C++",
    ]);
  });
});

describe("countPromptWords", () => {
  it("counts each word once per prompt and shows its most common spelling", () => {
    const stats = countPromptWords(
      ["typescript 重构 重构 重构", "TypeScript 报错", "TypeScript 部署", ""],
      whole,
    );
    expect(stats.prompts).toBe(4);
    expect(stats.distinct).toBe(4);
    expect(stats.words[0]).toEqual({ word: "TypeScript", count: 3 });
    expect(stats.words.find((item) => item.word === "重构")?.count).toBe(1);
  });

  it("returns only the top words", () => {
    const stats = countPromptWords(["alpha beta gamma", "gamma beta", "gamma"], whole, 2);
    expect(stats.words.map((item) => item.word)).toEqual(["gamma", "beta"]);
    expect(stats.distinct).toBe(3);
  });
});
