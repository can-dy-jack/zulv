import { describe, expect, it } from "vite-plus/test";
import { parseContextMarkdown, parseContextTokens } from "./acpContext.ts";

// Claude Code 2.1 的 `/context`(SDK 模式)原样输出,技能表截短了
const SAMPLE = `## Context Usage

**Model:** deepseek-v4.1-flash-1017  
**Tokens:** 13.2k / 1m (1%)

### Estimated usage by category

| Category | Tokens | Percentage |
|----------|--------|------------|
| System prompt | 2.2k | 0.2% |
| System tools | 5.3k | 0.5% |
| System tools (deferred) | 11.3k | 1.1% |
| MCP tools (deferred) | 700 | 0.1% |
| Skills | 5.7k | 0.5% |
| Messages | 8 | 0.0% |
| Something new | 1.5k | 0.1% |
| Free space | 1m | 96.9% |
| Autocompact buffer | 19k | 1.8% |

### Skills

| Skill | Source | Tokens |
|-------|--------|--------|
| agently-mail | User | ~30 |
| dataviz | Built-in | ~480 |
`;

describe("parseContextTokens", () => {
  it("reads Claude's abbreviations", () => {
    expect(parseContextTokens("13.2k")).toBe(13_200);
    expect(parseContextTokens("1m")).toBe(1_000_000);
    expect(parseContextTokens("~30")).toBe(30);
    expect(parseContextTokens("8")).toBe(8);
    expect(parseContextTokens("1,024")).toBe(1024);
    expect(parseContextTokens("lots")).toBeNull();
  });
});

describe("parseContextMarkdown", () => {
  it("reads the totals and the category table, merging deferred tools", () => {
    expect(parseContextMarkdown(SAMPLE)).toEqual({
      categories: [
        { key: "systemPrompt", label: "System prompt", tokens: 2200 },
        { key: "systemTools", label: "System tools", tokens: 5300 },
        { key: "deferredTools", label: "System tools (deferred)", tokens: 12_000 },
        { key: "skills", label: "Skills", tokens: 5700 },
        { key: "messages", label: "Messages", tokens: 8 },
        { key: null, label: "Something new", tokens: 1500 },
      ],
      used: 13_200,
      size: 1_000_000,
      free: 1_000_000,
      reserved: 19_000,
      model: "deepseek-v4.1-flash-1017",
    });
  });

  it("keeps the totals when the table is missing", () => {
    expect(parseContextMarkdown("## Context Usage\n\n**Tokens:** 50k / 200k (25%)\n")).toEqual({
      categories: [],
      used: 50_000,
      size: 200_000,
    });
  });

  it("gives up on anything else", () => {
    expect(parseContextMarkdown("Hello there")).toBeNull();
    expect(parseContextMarkdown("## Context Usage\n\nno numbers here")).toBeNull();
  });
});
