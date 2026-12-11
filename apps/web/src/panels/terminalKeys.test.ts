import { describe, expect, it } from "vite-plus/test";
import { shellKeySequence } from "./terminalKeys.ts";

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
