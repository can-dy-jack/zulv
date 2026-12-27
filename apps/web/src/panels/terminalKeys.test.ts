import { describe, expect, it } from "vite-plus/test";
import { clipboardKey, shellKeySequence } from "./terminalKeys.ts";

const key = (
  key: string,
  mods: Partial<Record<"metaKey" | "altKey" | "ctrlKey" | "shiftKey", boolean>> = {},
) => ({
  key,
  metaKey: false,
  altKey: false,
  ctrlKey: false,
  shiftKey: false,
  ...mods,
});
const mac = { mac: true, alternateScreen: false };

describe("shellKeySequence", () => {
  it("maps the macOS line editing shortcuts", () => {
    expect(shellKeySequence(key("k", { metaKey: true }), mac)).toEqual({ clear: true });
    expect(shellKeySequence(key("ArrowLeft", { metaKey: true }), mac)).toEqual({ send: "\x01" });
    expect(shellKeySequence(key("ArrowRight", { metaKey: true }), mac)).toEqual({ send: "\x05" });
    expect(shellKeySequence(key("Backspace", { metaKey: true }), mac)).toEqual({ send: "\x15" });
    expect(shellKeySequence(key("ArrowLeft", { altKey: true }), mac)).toEqual({ send: "\x1bb" });
    expect(shellKeySequence(key("ArrowRight", { altKey: true }), mac)).toEqual({ send: "\x1bf" });
  });

  it("leaves everything else alone", () => {
    expect(shellKeySequence(key("j", { metaKey: true }), mac)).toBeNull();
    expect(shellKeySequence(key("a"), mac)).toBeNull();
    expect(shellKeySequence(key("ArrowLeft", { metaKey: true, shiftKey: true }), mac)).toBeNull();
  });

  it("does nothing inside full-screen programs or on other platforms", () => {
    expect(
      shellKeySequence(key("k", { metaKey: true }), { mac: true, alternateScreen: true }),
    ).toBeNull();
    expect(
      shellKeySequence(key("ArrowLeft", { altKey: true }), { mac: false, alternateScreen: false }),
    ).toBeNull();
  });
});

describe("clipboardKey", () => {
  const win = { mac: false, hasSelection: false };
  it("copies with Ctrl+C only when something is selected, otherwise leaves ^C to the shell", () => {
    expect(clipboardKey(key("c", { ctrlKey: true }), { ...win, hasSelection: true })).toBe("copy");
    expect(clipboardKey(key("c", { ctrlKey: true }), win)).toBeNull();
    expect(clipboardKey(key("C", { ctrlKey: true, shiftKey: true }), win)).toBe("copy");
  });

  it("pastes with Ctrl+V and Ctrl+Shift+V", () => {
    expect(clipboardKey(key("v", { ctrlKey: true }), win)).toBe("paste");
    expect(clipboardKey(key("V", { ctrlKey: true, shiftKey: true }), win)).toBe("paste");
  });

  it("leaves macOS and other chords alone", () => {
    expect(
      clipboardKey(key("v", { ctrlKey: true }), { mac: true, hasSelection: false }),
    ).toBeNull();
    expect(clipboardKey(key("v", { ctrlKey: true, altKey: true }), win)).toBeNull();
    expect(clipboardKey(key("x", { ctrlKey: true }), win)).toBeNull();
    expect(clipboardKey(key("v"), win)).toBeNull();
  });
});
