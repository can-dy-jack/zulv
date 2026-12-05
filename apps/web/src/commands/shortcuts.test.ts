import { describe, expect, it } from "vite-plus/test";
import { formatShortcut, matchesShortcut } from "./shortcuts.ts";

const event = (init: Partial<KeyboardEvent>) =>
  ({
    key: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...init,
  }) as KeyboardEvent;

describe("shortcuts", () => {
  it("matches ⌘ on macOS and Ctrl elsewhere, but not the other platform's modifier", () => {
    expect(matchesShortcut(event({ key: "b", metaKey: true }), "mod+b", true)).toBe(true);
    expect(matchesShortcut(event({ key: "b", ctrlKey: true }), "mod+b", true)).toBe(false);
    expect(matchesShortcut(event({ key: "b", ctrlKey: true }), "mod+b", false)).toBe(true);
    expect(matchesShortcut(event({ key: "b", metaKey: true }), "mod+b", false)).toBe(false);
  });

  it("requires exactly the declared modifiers", () => {
    expect(matchesShortcut(event({ key: "o", metaKey: true }), "mod+shift+o", true)).toBe(false);
    expect(
      matchesShortcut(event({ key: "O", metaKey: true, shiftKey: true }), "mod+shift+o", true),
    ).toBe(true);
    expect(matchesShortcut(event({ key: "b" }), "mod+b", true)).toBe(false);
    expect(matchesShortcut(event({ key: "b", metaKey: true, altKey: true }), "mod+b", true)).toBe(
      false,
    );
  });

  it("formats for display", () => {
    expect(formatShortcut("mod+shift+o", true)).toBe("⌘⇧O");
    expect(formatShortcut("mod+shift+o", false)).toBe("Ctrl+Shift+O");
    expect(formatShortcut("mod+,", true)).toBe("⌘,");
  });
});
