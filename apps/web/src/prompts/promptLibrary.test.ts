import type { PromptItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  cleanTagInput,
  countUngrouped,
  duplicatePromptTitle,
  extractGroups,
  extractTags,
  filterPrompts,
  highlightSegments,
  insertPromptAtCursor,
  partitionPrompts,
  promptDisplayTitle,
  promptPreviewBody,
  promptStats,
  sameTags,
  sortPrompts,
} from "./promptLibrary.ts";

function makePrompt(overrides: Partial<PromptItem> & { readonly id: string }): PromptItem {
  return {
    title: "",
    content: "Prompt body",
    groupName: "",
    tags: [],
    pinned: false,
    useCount: 0,
    lastUsedAt: null,
    createdAt: "2026-12-23T01:00:00.000Z",
    updatedAt: "2026-12-23T01:00:00.000Z",
    ...overrides,
  };
}

describe("promptLibrary helpers", () => {
  it("sorts pinned prompts first, then by most recent use or update", () => {
    const a = makePrompt({ id: "a", updatedAt: "2026-12-23T01:00:00.000Z" });
    const b = makePrompt({
      id: "b",
      updatedAt: "2026-12-23T02:00:00.000Z",
      lastUsedAt: "2026-12-23T05:00:00.000Z",
    });
    const c = makePrompt({
      id: "c",
      pinned: true,
      updatedAt: "2026-12-23T01:00:00.000Z",
    });
    const d = makePrompt({ id: "d", updatedAt: "2026-12-23T04:00:00.000Z" });

    expect(sortPrompts([a, b, c, d]).map((item) => item.id)).toEqual(["c", "b", "d", "a"]);
  });

  it("supports sorting by mostUsed, recentlyUpdated, and title", () => {
    const a = makePrompt({
      id: "a",
      title: "Zebra",
      useCount: 1,
      updatedAt: "2026-12-23T04:00:00.000Z",
    });
    const b = makePrompt({
      id: "b",
      title: "Alpha",
      useCount: 8,
      updatedAt: "2026-12-23T01:00:00.000Z",
    });
    const c = makePrompt({
      id: "c",
      title: "Beta",
      useCount: 3,
      updatedAt: "2026-12-23T06:00:00.000Z",
    });

    expect(sortPrompts([a, b, c], "mostUsed").map((item) => item.id)).toEqual(["b", "c", "a"]);
    expect(sortPrompts([a, b, c], "recentlyUpdated").map((item) => item.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(sortPrompts([a, b, c], "title").map((item) => item.id)).toEqual(["b", "c", "a"]);
  });

  it("filters by query, pinned, group, and multi-tag AND matching", () => {
    const items = [
      makePrompt({
        id: "1",
        title: "Bug triage",
        content: "Check reproduction steps",
        groupName: "Engineering",
        tags: ["debug", "ts"],
      }),
      makePrompt({
        id: "2",
        title: "Release checklist",
        content: "Verify bug fixes and tags",
        groupName: "Engineering",
        tags: ["release", "ts"],
        pinned: true,
      }),
      makePrompt({
        id: "3",
        title: "PR review",
        content: "Focus on edge cases",
        groupName: "",
        tags: ["review"],
      }),
    ];

    expect(filterPrompts(items, "bug").map((item) => item.id)).toEqual(["2", "1"]);
    expect(filterPrompts(items, "bug tags").map((item) => item.id)).toEqual(["2"]);
    expect(filterPrompts(items, "#review").map((item) => item.id)).toEqual(["3"]);
    expect(filterPrompts(items, "engineering").map((item) => item.id)).toEqual(["2", "1"]);
    expect(filterPrompts(items, "missing")).toEqual([]);
    expect(filterPrompts(items, "", { filter: "pinned" }).map((item) => item.id)).toEqual(["2"]);
    expect(filterPrompts(items, "", { group: "Engineering" }).map((item) => item.id)).toEqual([
      "2",
      "1",
    ]);
    expect(filterPrompts(items, "", { group: "" }).map((item) => item.id)).toEqual(["3"]);
    expect(filterPrompts(items, "", { tags: ["ts"] }).map((item) => item.id)).toEqual(["2", "1"]);
    expect(filterPrompts(items, "", { tags: ["ts", "debug"] }).map((item) => item.id)).toEqual([
      "1",
    ]);
  });

  it("extracts groups, ungrouped counts, and tag frequencies", () => {
    const items = [
      makePrompt({ id: "1", groupName: "Writing", tags: ["blog", "cn"] }),
      makePrompt({ id: "2", groupName: "Code", tags: ["ts", "Blog"] }),
      makePrompt({ id: "3", groupName: "Code", tags: ["ts"] }),
      makePrompt({ id: "4", groupName: "", tags: [] }),
    ];

    expect(extractGroups(items)).toEqual([
      { name: "Code", count: 2 },
      { name: "Writing", count: 1 },
    ]);
    expect(countUngrouped(items)).toBe(1);
    expect(extractTags(items)).toEqual([
      { name: "blog", count: 2 },
      { name: "ts", count: 2 },
      { name: "cn", count: 1 },
    ]);
    expect(cleanTagInput("  ##React  ")).toBe("React");
    expect(sameTags(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameTags(["a", "b"], ["b", "a"])).toBe(false);
  });

  it("partitions pinned and unpinned items preserving order", () => {
    const items = [
      makePrompt({ id: "1", pinned: true }),
      makePrompt({ id: "2", pinned: false }),
      makePrompt({ id: "3", pinned: true }),
      makePrompt({ id: "4", pinned: false }),
    ];
    const parts = partitionPrompts(items);
    expect(parts.pinned.map((i) => i.id)).toEqual(["1", "3"]);
    expect(parts.others.map((i) => i.id)).toEqual(["2", "4"]);
  });

  it("derives display title and preview body without repeating the first line", () => {
    const titled = makePrompt({
      id: "1",
      title: "Refactor",
      content: "Keep behavior identical.\nAdd unit tests.",
    });
    expect(promptDisplayTitle(titled, "Untitled")).toBe("Refactor");
    expect(promptPreviewBody(titled)).toBe("Keep behavior identical. Add unit tests.");

    const untitled = makePrompt({
      id: "2",
      title: "",
      content: "\n  First meaningful line\nSecond line\nThird line",
    });
    expect(promptDisplayTitle(untitled, "Untitled")).toBe("First meaningful line");
    expect(promptPreviewBody(untitled)).toBe("Second line Third line");

    const singleLineUntitled = makePrompt({
      id: "3",
      title: "",
      content: "One liner only",
    });
    expect(promptDisplayTitle(singleLineUntitled, "Untitled")).toBe("One liner only");
    expect(promptPreviewBody(singleLineUntitled)).toBe("");
  });

  it("computes character and line stats", () => {
    expect(promptStats("")).toEqual({ chars: 0, lines: 0 });
    expect(promptStats("hello")).toEqual({ chars: 5, lines: 1 });
    expect(promptStats("line 1\nline 2\nline 3")).toEqual({ chars: 20, lines: 3 });
  });

  it("builds duplicate prompt titles safely", () => {
    expect(duplicatePromptTitle("", "(Copy)")).toBe("");
    expect(duplicatePromptTitle("  Code review ", "(Copy)")).toBe("Code review (Copy)");
  });

  it("splits search highlight segments and merges overlapping matches", () => {
    expect(highlightSegments("Refactor code review", "code ref")).toEqual([
      { text: "Ref", match: true },
      { text: "actor ", match: false },
      { text: "code", match: true },
      { text: " review", match: false },
    ]);
    expect(highlightSegments("Hello world", "ell llo")).toEqual([
      { text: "H", match: false },
      { text: "ello", match: true },
      { text: " world", match: false },
    ]);
    expect(highlightSegments("No match", "xyz")).toEqual([{ text: "No match", match: false }]);
  });

  it("inserts prompt content at cursor or replaces the active selection", () => {
    expect(insertPromptAtCursor("hello world", 5, 5, " brave")).toEqual({
      text: "hello brave world",
      cursor: 11,
    });
    expect(insertPromptAtCursor("hello world", 6, 11, "zulv")).toEqual({
      text: "hello zulv",
      cursor: 10,
    });
    expect(insertPromptAtCursor("", 0, 0, "first")).toEqual({
      text: "first",
      cursor: 5,
    });
  });
});
