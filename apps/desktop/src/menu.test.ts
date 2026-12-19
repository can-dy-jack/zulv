import type { MenuItemConstructorOptions } from "electron";
import { SHORTCUTS, toAccelerator } from "@zulv/shared/shortcuts";
import { describe, expect, it } from "vite-plus/test";
import { messages, setLocale } from "./i18n.ts";
import { buildMenuTemplate } from "./menu.ts";

function build(platform: NodeJS.Platform) {
  const ran: string[] = [];
  setLocale("en");
  const template = buildMenuTemplate({
    platform,
    appName: "zulv",
    messages: messages().menu,
    runCommand: (id) => ran.push(id),
    openLogs: () => ran.push("open-logs"),
    clearBrowserData: () => ran.push("clear-browser-data"),
  });
  return { template, ran };
}

const flatten = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
  items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu as MenuItemConstructorOptions[]) : []),
  ]);

const click = (item: MenuItemConstructorOptions) => (item.click as (() => void) | undefined)?.();

describe("buildMenuTemplate", () => {
  it("has the app menu only on macOS, and Settings exactly once everywhere", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const { template } = build(platform);
      expect(template[0]?.label === "zulv").toBe(platform === "darwin");
      const settings = flatten(template).filter((item) => item.label === "Settings…");
      expect(settings).toHaveLength(1);
    }
  });

  it("shows every shortcut from SHORTCUTS with the same chord and hands clicks to the page", () => {
    const { template, ran } = build("darwin");
    const items = flatten(template);
    for (const [id, { keys }] of Object.entries(SHORTCUTS)) {
      const item = items.find((candidate) => candidate.accelerator === toAccelerator(keys));
      expect(item, id).toBeDefined();
      expect(item!.registerAccelerator).toBe(false);
      click(item!);
      expect(ran.at(-1)).toBe(id);
    }
  });

  it("labels every item, including role items whose default label is English-only", () => {
    for (const platform of ["darwin", "win32"] as const) {
      const items = flatten(build(platform).template).filter((item) => item.type !== "separator");
      for (const item of items) expect(item.label, item.role).toBeTruthy();
    }
  });

  it("has a Help menu whose only item opens the logs folder", () => {
    const { template, ran } = build("darwin");
    const help = template.at(-1)!;
    expect(help.role).toBe("help");
    const items = help.submenu as MenuItemConstructorOptions[];
    expect(items).toHaveLength(1);
    click(items[0]!);
    expect(ran).toEqual(["open-logs"]);
  });

  it("offers clearing the built-in browser data from the View menu", () => {
    const { template, ran } = build("linux");
    const item = flatten(template).find((entry) => entry.label === "Clear Built-in Browser Data…");
    expect(item).toBeDefined();
    click(item!);
    expect(ran).toEqual(["clear-browser-data"]);
  });

  it("shows the menu bar icon checkbox only on macOS when wired", () => {
    setLocale("en");
    let toggled = false;
    const macItems = flatten(
      buildMenuTemplate({
        platform: "darwin",
        appName: "zulv",
        messages: messages().menu,
        runCommand: () => {},
        openLogs: () => {},
        clearBrowserData: () => {},
        menuBarIcon: { enabled: true, toggle: () => (toggled = true) },
      }),
    );
    const toggleItem = macItems.find((entry) => entry.label === "Show Menu Bar Icon");
    expect(toggleItem).toMatchObject({ type: "checkbox", checked: true });
    click(toggleItem!);
    expect(toggled).toBe(true);

    const winItems = flatten(
      buildMenuTemplate({
        platform: "win32",
        appName: "zulv",
        messages: messages().menu,
        runCommand: () => {},
        openLogs: () => {},
        clearBrowserData: () => {},
        menuBarIcon: { enabled: true, toggle: () => {} },
      }),
    );
    expect(winItems.find((entry) => entry.label === "Show Menu Bar Icon")).toBeUndefined();
  });
});
