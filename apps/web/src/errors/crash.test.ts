import { describe, expect, it } from "vite-plus/test";
import {
  describeError,
  formatCrashReport,
  isChunkLoadError,
  recentErrors,
  recordGlobalError,
} from "./crash.ts";

describe("describeError", () => {
  it("handles errors, strings and arbitrary values", () => {
    expect(describeError(new TypeError("boom"))).toMatchObject({
      name: "TypeError",
      message: "boom",
    });
    expect(describeError("plain")).toEqual({ name: "Error", message: "plain", stack: "" });
    expect(describeError({ code: 7 }).message).toBe('{"code":7}');
    expect(describeError(undefined).message).toBe("undefined");
  });
});

describe("isChunkLoadError", () => {
  it("recognises the ways a lazy chunk fails to load", () => {
    expect(
      isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: /a.js")),
    ).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
    const named = new Error("x");
    named.name = "ChunkLoadError";
    expect(isChunkLoadError(named)).toBe(true);
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined"))).toBe(false);
  });
});

describe("formatCrashReport", () => {
  it("drops the URL fragment (it carries the token) and includes recent errors", () => {
    recordGlobalError(new Error("earlier"));
    const text = formatCrashReport({
      error: new Error("boom"),
      componentStack: "\n    at Foo\n",
      url: "http://127.0.0.1:27182/threads/1#token=secret",
      userAgent: "UA",
      now: new Date("2026-01-02T03:04:05Z"),
    });
    expect(text).toContain("Error: boom");
    expect(text).toContain("URL: http://127.0.0.1:27182/threads/1\n");
    expect(text).not.toContain("secret");
    expect(text).toContain("Time: 2026-01-02T03:04:05.000Z");
    expect(text).toContain("Component stack:\nat Foo");
    expect(text).toContain("Error: earlier");
  });

  it("keeps only the latest few global errors", () => {
    for (let i = 0; i < 20; i += 1) recordGlobalError(new Error(`e${i}`));
    expect(recentErrors()).toHaveLength(8);
    expect(recentErrors().at(-1)).toContain("e19");
  });
});
