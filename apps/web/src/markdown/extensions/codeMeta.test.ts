import { describe, expect, it } from "vite-plus/test";
import { codeDownloadName, codeFenceLines, codeFenceTitle, mergeLineRanges } from "./codeMeta.ts";

describe("codeFenceTitle", () => {
  it.each([
    ['```ts title="src/main.ts"\nconst x = 1;\n```', "src/main.ts"],
    ["~~~js title='a b.js'\nx\n~~~", "a b.js"],
    ["```ts title=bare.ts\nx\n```", "bare.ts"],
    ['```ts title="with space.ts"\nx\n```', "with space.ts"],
    ["```ts [docs/read me.md]\nx\n```", "docs/read me.md"],
    ['> ```py title="quoted.py"\nx\n> ```', "quoted.py"],
    ['  ```rs title="main.rs"\nx\n  ```', "main.rs"],
    ['```ts title="a.ts" {1,3-4}\nx\n```', "a.ts"],
  ])("reads the file name from the info string: %j", (source, expected) => {
    expect(codeFenceTitle(source)).toBe(expected);
  });

  it.each([
    "```ts\nx\n```",
    "```\nx\n```",
    "```ts {1,3-4}\nx\n```",
    '```ts title=""\nx\n```',
    "```ts []\nx\n```",
    "plain paragraph, not a fence",
  ])("returns null without a title: %j", (source) => {
    expect(codeFenceTitle(source)).toBeNull();
  });
});

describe("codeFenceLines", () => {
  it.each([
    [
      "```ts {1,3-5}\nx\n```",
      [
        [1, 1],
        [3, 5],
      ],
    ],
    [
      "```ts {1, 3-4, 7}\nx\n```",
      [
        [1, 1],
        [3, 4],
        [7, 7],
      ],
    ],
    ['```ts title="a{9}.ts" {2}\nx\n```', [[2, 2]]],
    ['```ts title="{1}.ts"\nx\n```', []],
    ["```ts {5-2}\nx\n```", []],
    ["```ts\nx\n```", []],
    ["plain text", []],
  ])("parses line ranges from the info string: %j", (source, expected) => {
    expect(codeFenceLines(source)).toEqual(expected);
  });
});

describe("mergeLineRanges", () => {
  it("merges adjacent or overlapping ranges of the same kind only", () => {
    expect(
      mergeLineRanges([
        { from: 3, to: 4, kind: "added" },
        { from: 1, to: 2, kind: "added" },
        { from: 5, to: 5, kind: "removed" },
        { from: 10, to: 12, kind: "highlight" },
        { from: 11, to: 13, kind: "highlight" },
      ]),
    ).toEqual([
      { from: 1, to: 4, kind: "added" },
      { from: 5, to: 5, kind: "removed" },
      { from: 10, to: 13, kind: "highlight" },
    ]);
  });

  it("returns an empty list for no ranges", () => {
    expect(mergeLineRanges([])).toEqual([]);
  });
});

describe("codeDownloadName", () => {
  it("keeps only the base name of the title", () => {
    expect(codeDownloadName("src/main.ts", "ts")).toBe("main.ts");
    expect(codeDownloadName("..\\win\\evil.exe", "exe")).toBe("evil.exe");
  });

  it("strips characters a file name cannot contain", () => {
    expect(codeDownloadName('a<b>:"|?*.ts', "ts")).toBe("ab.ts");
  });

  it("falls back to a snippet name based on the language", () => {
    expect(codeDownloadName(null, "ts")).toBe("snippet.ts");
    expect(codeDownloadName(null, "C++")).toBe("snippet.C++");
    expect(codeDownloadName(null, null)).toBe("snippet.txt");
    expect(codeDownloadName("  ", "ts")).toBe("snippet.ts");
  });
});
