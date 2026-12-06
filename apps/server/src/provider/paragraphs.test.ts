import { describe, expect, it } from "vite-plus/test";
import { splitBufferedText } from "./paragraphs.ts";

describe("splitBufferedText", () => {
  it("holds a paragraph that is still being written", () => {
    expect(splitBufferedText("Hello wor")).toEqual({ ready: "", rest: "Hello wor" });
    expect(splitBufferedText("Hello world\nsecond line")).toEqual({
      ready: "",
      rest: "Hello world\nsecond line",
    });
  });

  it("releases text up to a blank line", () => {
    expect(splitBufferedText("First.\n\nSecond")).toEqual({
      ready: "First.\n\n",
      rest: "Second",
    });
  });

  it("holds an open code fence whole, and releases it once closed", () => {
    expect(splitBufferedText("Intro\n\n```ts\nconst a = 1;\n\nconst b")).toEqual({
      ready: "Intro\n\n",
      rest: "```ts\nconst a = 1;\n\nconst b",
    });
    expect(splitBufferedText("```ts\nconst a = 1;\n```\nafter")).toEqual({
      ready: "```ts\nconst a = 1;\n```\n",
      rest: "after",
    });
  });

  it("releases list items as they start, but not a half-written marker", () => {
    expect(splitBufferedText("- one\n- two")).toEqual({ ready: "- one\n", rest: "- two" });
    expect(splitBufferedText("- one\n-")).toEqual({ ready: "", rest: "- one\n-" });
  });

  it("holds a section title until content follows", () => {
    expect(splitBufferedText("Intro\n\n## Title\n")).toEqual({
      ready: "Intro\n\n",
      rest: "## Title\n",
    });
  });
});
