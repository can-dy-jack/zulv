import { describe, expect, it } from "vite-plus/test";
import { findOccurrences, hasOccurrence, stepIndex } from "./textFind.ts";

describe("findOccurrences", () => {
  it("matches case-insensitively without overlapping", () => {
    expect(findOccurrences("Foo foo FOO", "foo")).toEqual([0, 4, 8]);
    expect(findOccurrences("aaaa", "aa")).toEqual([0, 2]);
  });

  it("keeps offsets aligned with the source when lowercasing changes length", () => {
    expect(findOccurrences("İstanbul is", "is")).toEqual([9]);
  });

  it("finds curly apostrophes with a straight one", () => {
    expect(findOccurrences("don’t", "don't")).toEqual([0]);
  });

  it("returns nothing for an empty query or text", () => {
    expect(findOccurrences("abc", "")).toEqual([]);
    expect(findOccurrences("", "a")).toEqual([]);
  });

  it("works with CJK text", () => {
    expect(findOccurrences("这是对话内查找，查找文字", "查找")).toEqual([5, 8]);
  });
});

describe("hasOccurrence", () => {
  it("is case-insensitive and false for an empty query", () => {
    expect(hasOccurrence("Hello World", "world")).toBe(true);
    expect(hasOccurrence("Hello", "")).toBe(false);
  });
});

describe("stepIndex", () => {
  it("wraps around both ends", () => {
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(1, 3, 1)).toBe(2);
  });

  it("clamps out-of-range indexes and handles no matches", () => {
    expect(stepIndex(9, 3, 1)).toBe(0);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });
});
