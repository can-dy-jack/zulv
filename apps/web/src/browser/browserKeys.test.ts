import { describe, expect, it } from "vite-plus/test";
import { browserShortcut } from "./browserKeys.ts";

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("browserShortcut", () => {
  it("maps the browser chords on each platform", () => {
    expect(browserShortcut(key("l", { metaKey: true }), true)).toBe("focus-address");
    expect(browserShortcut(key("R", { metaKey: true }), true)).toBe("reload");
    expect(browserShortcut(key("[", { ctrlKey: true }), false)).toBe("back");
    expect(browserShortcut(key("]", { ctrlKey: true }), false)).toBe("forward");
  });

  it("ignores other modifiers, the other platform's key and plain typing", () => {
    expect(browserShortcut(key("l", { ctrlKey: true }), true)).toBeNull();
    expect(browserShortcut(key("r", { metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(browserShortcut(key("l"), true)).toBeNull();
    expect(browserShortcut(key("k", { metaKey: true }), true)).toBeNull();
  });
});
