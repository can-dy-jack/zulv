import { describe, expect, it } from "vite-plus/test";
import {
  continuationPrompt,
  mergeHookOutcomes,
  parseHookOutput,
  withHookContext,
  type HandlerOutcome,
} from "./hookResults.ts";

describe("parseHookOutput", () => {
  it("treats blank output as no opinion and {} as invalid", () => {
    expect(parseHookOutput("Stop", " \n")).toEqual({ ok: true, decision: null });
    expect(parseHookOutput("Stop", "{}").ok).toBe(false);
    expect(parseHookOutput("SessionStart", "not json").ok).toBe(false);
  });

  it("accepts only the shapes each event defines", () => {
    expect(parseHookOutput("SessionStart", '{"additional_context":"x"}')).toEqual({
      ok: true,
      decision: { kind: "context", context: "x" },
    });
    expect(parseHookOutput("SessionStart", '{"decision":"deny","reason":"r"}').ok).toBe(false);
    expect(parseHookOutput("UserPromptSubmit", '{"decision":"deny","reason":"r"}')).toEqual({
      ok: true,
      decision: { kind: "deny", reason: "r" },
    });
    expect(parseHookOutput("UserPromptSubmit", '{"additional_context":"x","extra":1}').ok).toBe(
      false,
    );
    expect(parseHookOutput("UserPromptSubmit", '{"additional_context":""}').ok).toBe(false);
    expect(parseHookOutput("Stop", '{"decision":"continue","reason":"run tests"}')).toEqual({
      ok: true,
      decision: { kind: "continue", reason: "run tests" },
    });
    expect(parseHookOutput("Stop", '{"additional_context":"x"}').ok).toBe(false);
  });
});

const outcome = (over: Partial<HandlerOutcome>): HandlerOutcome => ({
  plugin: "p",
  decision: null,
  failed: false,
  failClosed: false,
  ...over,
});

describe("mergeHookOutcomes", () => {
  const failure = (plugin: string) => `${plugin} failed`;

  it("denies if any handler denies and drops the context", () => {
    expect(
      mergeHookOutcomes(
        "UserPromptSubmit",
        [
          outcome({ plugin: "a", decision: { kind: "context", context: "c" } }),
          outcome({ plugin: "b", decision: { kind: "deny", reason: "no" } }),
        ],
        failure,
      ),
    ).toEqual({ kind: "deny", reasons: [{ plugin: "b", reason: "no" }] });
  });

  it("fails open unless the plugin blocks on failure", () => {
    expect(mergeHookOutcomes("UserPromptSubmit", [outcome({ failed: true })], failure)).toEqual({
      kind: "proceed",
      contexts: [],
    });
    expect(
      mergeHookOutcomes("UserPromptSubmit", [outcome({ failed: true, failClosed: true })], failure),
    ).toEqual({ kind: "deny", reasons: [{ plugin: "p", reason: "p failed", failed: true }] });
    // 失败即拒绝只管 UserPromptSubmit:Stop 失败不续轮,SessionStart 失败不挡会话
    expect(
      mergeHookOutcomes("Stop", [outcome({ failed: true, failClosed: true })], failure).kind,
    ).toBe("proceed");
  });

  it("continues with every reason", () => {
    expect(
      mergeHookOutcomes(
        "Stop",
        [
          outcome({ plugin: "a", decision: { kind: "continue", reason: "tests" } }),
          outcome({ plugin: "b", decision: { kind: "continue", reason: "lint" } }),
          outcome({ plugin: "c" }),
        ],
        failure,
      ),
    ).toEqual({
      kind: "continue",
      reasons: [
        { plugin: "a", reason: "tests" },
        { plugin: "b", reason: "lint" },
      ],
    });
  });

  it("collects all context", () => {
    expect(
      mergeHookOutcomes(
        "SessionStart",
        [
          outcome({ plugin: "a", decision: { kind: "context", context: "x" } }),
          outcome({ plugin: "b", decision: { kind: "context", context: "y" } }),
        ],
        failure,
      ),
    ).toEqual({
      kind: "proceed",
      contexts: [
        { plugin: "a", context: "x" },
        { plugin: "b", context: "y" },
      ],
    });
  });
});

describe("prompt formatting", () => {
  it("puts hook context after the message so slash commands still lead", () => {
    expect(withHookContext("/review", [{ plugin: "a", context: "Use the checklist." }])).toBe(
      '/review\n\n<plugin-hook-context plugin="a">\nUse the checklist.\n</plugin-hook-context>',
    );
    expect(withHookContext("hi", [])).toBe("hi");
    expect(continuationPrompt([{ plugin: "a", reason: "Run the tests." }])).toBe(
      "Plugin hooks asked you to continue before finishing:\n- (a) Run the tests.",
    );
  });
});
