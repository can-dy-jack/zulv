import type { MenuItemConstructorOptions, WebPreferences } from "electron";
import { BROWSER_PARTITION } from "@zulv/shared/browser";
import { describe, expect, it } from "vite-plus/test";
import {
  browserUserAgent,
  buildGuestContextMenu,
  guestPermissionAllowed,
  guestShortcut,
  hardenWebviewAttach,
  type GuestInput,
} from "./browserGuest.ts";
import { messages, setLocale } from "./i18n.ts";

describe("hardenWebviewAttach", () => {
  it("forces the sandboxed settings and the shared partition whatever the page asked for", () => {
    const prefs: WebPreferences = {
      preload: "/tmp/evil.js",
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      webSecurity: false,
    };
    const params: Record<string, string> = {
      src: "http://localhost:5173/",
      partition: "persist:other",
      preload: "file:///tmp/evil.js",
    };
    expect(hardenWebviewAttach(prefs, params)).toBe(true);
    expect(prefs).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    });
    expect(prefs.preload).toBeUndefined();
    expect(params["preload"]).toBeUndefined();
    expect(params["partition"]).toBe(BROWSER_PARTITION);
  });

  it("refuses start addresses that are not http(s) or blank", () => {
    expect(hardenWebviewAttach({}, { src: "file:///etc/passwd" })).toBe(false);
    expect(hardenWebviewAttach({}, { src: "javascript:alert(1)" })).toBe(false);
    expect(hardenWebviewAttach({}, { src: "about:blank" })).toBe(true);
    expect(hardenWebviewAttach({}, {})).toBe(true);
  });
});

const key = (keyName: string, mods: Partial<GuestInput> = {}): GuestInput => ({
  type: "keyDown",
  key: keyName,
  meta: false,
  control: false,
  shift: false,
  alt: false,
  ...mods,
});

describe("guestShortcut", () => {
  it("routes browser keys to the tab before same-chord app commands", () => {
    expect(guestShortcut(key("l", { meta: true }), "darwin")).toEqual({
      browser: "focus-address",
    });
    expect(guestShortcut(key("r", { meta: true }), "darwin")).toEqual({ browser: "reload" });
    expect(guestShortcut(key("[", { meta: true }), "darwin")).toEqual({ browser: "back" });
    expect(guestShortcut(key("]", { control: true }), "linux")).toEqual({ browser: "forward" });
  });

  it("forwards app shortcuts but leaves find and plain typing to the page", () => {
    expect(guestShortcut(key("j", { meta: true }), "darwin")).toEqual({ app: "toggle-terminal" });
    expect(guestShortcut(key("B", { meta: true, shift: true }), "darwin")).toEqual({
      app: "toggle-right-panel",
    });
    expect(guestShortcut(key("k", { control: true }), "win32")).toEqual({ app: "palette" });
    expect(guestShortcut(key("f", { meta: true }), "darwin")).toBeNull();
    expect(guestShortcut(key("l"), "darwin")).toBeNull();
    // macOS 上 Ctrl+L 不是 ⌘L;按键抬起不算
    expect(guestShortcut(key("l", { control: true }), "darwin")).toBeNull();
    expect(guestShortcut({ ...key("l", { meta: true }), type: "keyUp" }, "darwin")).toBeNull();
  });
});

describe("buildGuestContextMenu", () => {
  setLocale("en");
  const m = messages().browser;
  const actions = {
    canGoBack: true,
    canGoForward: false,
    back: () => {},
    forward: () => {},
    reload: () => {},
    copyText: () => {},
    openExternal: () => {},
    inspect: () => {},
  };
  const base = {
    x: 1,
    y: 2,
    linkURL: "",
    selectionText: "",
    isEditable: false,
    pageURL: "http://localhost:3000/",
    editFlags: {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: false,
      canPaste: false,
      canSelectAll: false,
      canDelete: false,
      canEditRichly: false,
    },
  };
  const labels = (items: MenuItemConstructorOptions[]) =>
    items.map((item) => (item.type === "separator" ? "-" : item.label));

  it("has navigation, the page address and inspect on a plain page", () => {
    expect(labels(buildGuestContextMenu(base, m, actions))).toEqual([
      "Back",
      "Forward",
      "Reload",
      "-",
      "Open Page in System Browser",
      "Copy Page Address",
      "-",
      "Inspect Element",
    ]);
  });

  it("adds link items only for web links", () => {
    const withLink = labels(
      buildGuestContextMenu({ ...base, linkURL: "https://example.com/" }, m, actions),
    );
    expect(withLink.slice(0, 3)).toEqual(["Open Link in System Browser", "Copy Link Address", "-"]);
    const fileLink = labels(buildGuestContextMenu({ ...base, linkURL: "file:///x" }, m, actions));
    expect(fileLink).not.toContain("Copy Link Address");
  });
});

describe("session helpers", () => {
  it("strips Electron and app tokens from the user agent", () => {
    expect(
      browserUserAgent(
        "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 zulv/1.0.0 Chrome/140.0 Electron/45.5.0 Safari/537.36",
      ),
    ).toBe("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0 Safari/537.36");
  });

  it("allows only clipboard writes and fullscreen", () => {
    expect(guestPermissionAllowed("clipboard-sanitized-write")).toBe(true);
    expect(guestPermissionAllowed("fullscreen")).toBe(true);
    expect(guestPermissionAllowed("media")).toBe(false);
    expect(guestPermissionAllowed("notifications")).toBe(false);
  });
});
