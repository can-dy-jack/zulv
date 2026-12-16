import { describe, expect, it } from "vite-plus/test";
import { evaluateScript, pageAgentCall, parseKeyCombo } from "./pageAgent.ts";

describe("parseKeyCombo", () => {
  it("maps named keys and modifiers", () => {
    expect(parseKeyCombo("ArrowDown")).toEqual({ keyCode: "Down", modifiers: [], char: null });
    expect(parseKeyCombo("Enter")).toEqual({ keyCode: "Return", modifiers: [], char: "\r" });
    expect(parseKeyCombo("Shift+Tab")).toEqual({
      keyCode: "Tab",
      modifiers: ["shift"],
      char: null,
    });
    expect(parseKeyCombo("Control+a")).toEqual({
      keyCode: "a",
      modifiers: ["control"],
      char: null,
    });
    expect(parseKeyCombo("Meta+Enter")).toEqual({
      keyCode: "Return",
      modifiers: ["meta"],
      char: null,
    });
  });

  it("types printable characters", () => {
    expect(parseKeyCombo("a")).toEqual({ keyCode: "a", modifiers: [], char: "a" });
    expect(parseKeyCombo("Shift+A")).toEqual({ keyCode: "A", modifiers: ["shift"], char: "A" });
    expect(parseKeyCombo("Space")).toEqual({ keyCode: "Space", modifiers: [], char: " " });
    expect(parseKeyCombo("Control++")).toEqual({
      keyCode: "+",
      modifiers: ["control"],
      char: null,
    });
  });
});

describe("page agent scripts", () => {
  it("installs the agent before every call and passes arguments as JSON", () => {
    const script = pageAgentCall("focus", 'e"1', true);
    expect(script).toContain("__zulvAgent");
    expect(script.endsWith('window.__zulvAgent.focus("e\\"1", true)')).toBe(true);
    // 注入的是一段能单独解析的脚本
    // oxlint-disable-next-line no-implied-eval
    expect(() => new Function(script)).not.toThrow();
  });

  it("wraps expressions and functions for evaluation", () => {
    // oxlint-disable-next-line no-implied-eval
    expect(() => new Function(evaluateScript("document.title"))).not.toThrow();
    // oxlint-disable-next-line no-implied-eval
    expect(() => new Function(evaluateScript("() => 1 + 1"))).not.toThrow();
  });
});
