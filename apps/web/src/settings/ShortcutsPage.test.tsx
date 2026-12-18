import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vite-plus/test";
import "../i18n/index.ts";
import { shortcutController, SHORTCUTS, type ShortcutId } from "../commands/shortcuts.ts";
import { DEFAULT_SEND_KEY, setSendKey } from "../composer/sendKey.ts";
import { chordTokens, eventToChordString, ShortcutsPage } from "./ShortcutsPage.tsx";

afterEach(() => {
  setSendKey(DEFAULT_SEND_KEY);
  shortcutController.resetAll();
});

describe("ShortcutsPage helpers", () => {
  it("splits chords into individual keycap tokens for macOS and Windows/Linux", () => {
    expect(chordTokens("mod+shift+o", true)).toEqual(["⌘", "⇧", "O"]);
    expect(chordTokens("mod+shift+o", false)).toEqual(["Ctrl", "Shift", "O"]);
    expect(chordTokens("shift+enter", true)).toEqual(["⇧", "↵"]);
    expect(chordTokens("shift+enter", false)).toEqual(["Shift", "Enter"]);
    expect(chordTokens("mod+,", true)).toEqual(["⌘", ","]);
  });

  it("normalizes keyboard events into canonical chord strings", () => {
    expect(
      eventToChordString(
        { key: "K", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        true,
      ),
    ).toBe("mod+k");
    expect(
      eventToChordString(
        { key: "O", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false },
        false,
      ),
    ).toBe("mod+shift+o");
    expect(
      eventToChordString(
        { key: "Enter", metaKey: false, ctrlKey: false, shiftKey: true, altKey: false },
        true,
      ),
    ).toBe("shift+enter");
    expect(
      eventToChordString(
        { key: "Meta", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        true,
      ),
    ).toBeNull();
    expect(
      eventToChordString(
        { key: "k", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        true,
      ),
    ).toBeNull();
  });
});

describe("ShortcutsPage", () => {
  it("renders all four shortcut groups and every registered SHORTCUTS entry", () => {
    const html = renderToStaticMarkup(<ShortcutsPage />);
    for (const group of ["general", "conversation", "workspace", "browser"]) {
      expect(html).toContain(`data-shortcut-group="${group}"`);
    }
    for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
      expect(html).toContain(`data-shortcut-item="${id}"`);
    }
    expect(html).toContain('data-shortcut-item="send-message"');
    expect(html).toContain('data-shortcut-item="insert-newline"');
    expect(html).toContain('data-capture-toggle=""');
    expect(html).toContain('data-platform-switch=""');
  });

  it("reflects the active send-key mode in the conversation group", () => {
    setSendKey("mod-enter");
    const html = renderToStaticMarkup(<ShortcutsPage />);
    expect(html).toMatch(/data-shortcut-item="send-message"[\s\S]*?<kbd[^>]*>(?:⌘|Ctrl)<\/kbd>/);
  });

  it("shows editable triggers, custom indicators, unbound pills, and reset controls", () => {
    shortcutController.setShortcut("toggle-terminal", "mod+shift+j");
    shortcutController.setShortcut("open-in-editor", "");
    const html = renderToStaticMarkup(<ShortcutsPage />);
    expect(html).toContain('data-shortcut-edit="toggle-terminal"');
    expect(html).toContain('data-shortcut-reset="toggle-terminal"');
    expect(html).toContain('data-shortcuts-reset-all=""');
    expect(html).toMatch(/data-shortcut-item="toggle-terminal"[^>]*data-customized="true"/);
    expect(html).toMatch(/data-shortcut-item="open-in-editor"[\s\S]*?data-shortcut-unbound=""/);
  });
});
