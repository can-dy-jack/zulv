import { describe, expect, it } from "vite-plus/test";
import { insertTextScript, toTarget, withParam } from "./iframeDriver.ts";

describe("iframe browser helpers", () => {
  it("adds the ticket to the query without touching the anchor", () => {
    expect(withParam("/app", "t", "a b")).toBe("/app?t=a%20b");
    expect(withParam("/app?x=1#top", "t", "1")).toBe("/app?x=1&t=1#top");
  });

  it("shows preview addresses as the target's", () => {
    const preview = { origin: "http://10.0.0.2:40001", target: "http://localhost:5173" };
    expect(toTarget("http://10.0.0.2:40001/a?b#c", preview)).toBe("http://localhost:5173/a?b#c");
    expect(toTarget("http://other/", preview)).toBe("http://other/");
    expect(toTarget("http://10.0.0.2:40001/", null)).toBe("http://10.0.0.2:40001/");
  });

  it("builds a standalone text-insertion script", () => {
    // oxlint-disable-next-line no-implied-eval
    expect(() => new Function(insertTextScript('a"b'))).not.toThrow();
  });
});
