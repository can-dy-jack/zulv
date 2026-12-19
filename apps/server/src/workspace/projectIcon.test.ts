import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import {
  createProjectIcons,
  extractIconHrefs,
  isUsableIconPath,
  MAX_ICON_BYTES,
  resolveProjectIconPath,
} from "./projectIcon.ts";

const write = (root: string, path: string, content = "x") => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), content);
};

describe("extractIconHrefs", () => {
  it("reads link tags whatever the attribute order, quoting or rel token list", () => {
    const html = `
      <link href="/a.svg" rel="icon">
      <link rel='shortcut icon' href='b.png?v=2'>
      <link rel=icon href=c.ico>
      <link rel="stylesheet" href="/style.css">
      <link rel="icon" href="{url}">`;
    expect(extractIconHrefs(html)).toEqual(["/a.svg", "b.png", "c.ico"]);
  });

  it("reads icons declared in route sources", () => {
    const source = `links: () => [{ rel: "icon", href: "/logo.svg" }, { rel: "preload", href: "/x.js" }]`;
    expect(extractIconHrefs(source)).toEqual(["/logo.svg"]);
  });
});

describe("resolveProjectIconPath", () => {
  it("prefers well-known files in order", async () => {
    const root = tempDir("icon-");
    write(root, "public/favicon.png");
    write(root, "favicon.svg");
    expect(await resolveProjectIconPath(root)).toBe(join(root, "favicon.svg"));
  });

  it("follows the icon an html file declares, looking in public first", async () => {
    const root = tempDir("icon-");
    write(root, "index.html", `<link rel="icon" href="/brand.svg">`);
    write(root, "public/brand.svg");
    expect(await resolveProjectIconPath(root)).toBe(join(root, "public/brand.svg"));
  });

  it("ignores remote and data hrefs, and uses the fallback last", async () => {
    const root = tempDir("icon-");
    write(root, "index.html", `<link rel="icon" href="https://x.test/i.png">`);
    expect(await resolveProjectIconPath(root)).toBeNull();
    write(root, "web/favicon.png");
    expect(await resolveProjectIconPath(root)).toBe(join(root, "web/favicon.png"));
  });

  it("rejects non-image, oversized and empty files", async () => {
    const root = tempDir("icon-");
    write(root, "favicon.svg", "");
    write(root, "favicon.ico", "x".repeat(MAX_ICON_BYTES + 1));
    write(root, "assets/icon.svg.txt");
    expect(await resolveProjectIconPath(root)).toBeNull();
  });

  it("does not follow symlinks or hrefs out of the project", async () => {
    const root = tempDir("icon-");
    const outside = tempDir("outside-");
    write(outside, "secret.png");
    symlinkSync(join(outside, "secret.png"), join(root, "favicon.png"));
    write(root, "index.html", `<link rel="icon" href="../${outside.split("/").pop()}/secret.png">`);
    expect(await resolveProjectIconPath(root)).toBeNull();
  });

  it("uses the icon the project file declares over detected ones", async () => {
    const root = tempDir("icon-");
    write(root, "favicon.svg");
    write(root, "brand/logo.png");
    write(root, ".zulv/project.json", JSON.stringify({ icon: "brand/logo.png" }));
    expect(await resolveProjectIconPath(root)).toBe(join(root, "brand/logo.png"));
  });

  it("ignores a broken or escaping project file", async () => {
    const root = tempDir("icon-");
    write(root, "favicon.svg");
    write(root, ".zulv/project.json", "{ nope");
    expect(await resolveProjectIconPath(root)).toBe(join(root, "favicon.svg"));
    write(root, ".zulv/project.json", JSON.stringify({ icon: "../../etc/x.png" }));
    expect(await resolveProjectIconPath(root)).toBe(join(root, "favicon.svg"));
  });

  it("prefers the user's icon, allows absolute paths outside the project, and falls back when it is gone", async () => {
    const root = tempDir("icon-");
    const elsewhere = tempDir("elsewhere-");
    write(root, "favicon.svg");
    write(root, ".zulv/project.json", JSON.stringify({ icon: "favicon.svg" }));
    write(root, "mine.png");
    write(elsewhere, "app.png");
    expect(await resolveProjectIconPath(root, "mine.png")).toBe(join(root, "mine.png"));
    expect(await resolveProjectIconPath(root, join(elsewhere, "app.png"))).toBe(
      join(elsewhere, "app.png"),
    );
    expect(await resolveProjectIconPath(root, "missing.png")).toBe(join(root, "favicon.svg"));
  });

  it("keeps a relative user path inside the project", async () => {
    const root = tempDir("icon-");
    const elsewhere = tempDir("elsewhere-");
    write(elsewhere, "app.png");
    const escape = `../${elsewhere.split("/").pop()}/app.png`;
    expect(await isUsableIconPath(root, escape)).toBe(false);
    write(root, "ok.png");
    expect(await isUsableIconPath(root, "ok.png")).toBe(true);
    expect(await isUsableIconPath(root, "ok.txt")).toBe(false);
  });

  it("returns null for a missing directory", async () => {
    expect(await resolveProjectIconPath(join(tempDir("icon-"), "nope"))).toBeNull();
  });

  it("finds desktop/logo icons and falls back to first-level monorepo apps", async () => {
    const desktopRoot = tempDir("icon-desktop-");
    write(desktopRoot, "src-tauri/icons/icon.png");
    expect(await resolveProjectIconPath(desktopRoot)).toBe(
      join(desktopRoot, "src-tauri/icons/icon.png"),
    );

    const monoRoot = tempDir("icon-mono-");
    write(monoRoot, "apps/web/public/favicon.svg");
    expect(await resolveProjectIconPath(monoRoot)).toBe(
      join(monoRoot, "apps/web/public/favicon.svg"),
    );

    const monoHtmlRoot = tempDir("icon-mono-html-");
    write(monoHtmlRoot, "apps/web/index.html", `<link rel="icon" href="/brand.png">`);
    write(monoHtmlRoot, "apps/web/public/brand.png");
    expect(await resolveProjectIconPath(monoHtmlRoot)).toBe(
      join(monoHtmlRoot, "apps/web/public/brand.png"),
    );
  });

  it("ignores hidden or escaping paths inside monorepo apps", async () => {
    const root = tempDir("icon-mono-escape-");
    const outside = tempDir("outside-");
    write(outside, "secret.png");
    write(root, "apps/.hidden/favicon.svg");
    write(
      root,
      "apps/web/index.html",
      `<link rel="icon" href="../../../${outside.split("/").pop()}/secret.png">`,
    );
    expect(await resolveProjectIconPath(root)).toBeNull();
  });
});

describe("createProjectIcons", () => {
  const project = (rootPath: string, id = "p1") => ({
    id,
    name: "p",
    rootPath,
    isGit: false,
  });

  it("returns a data url, caches it, and skips the scratch project", async () => {
    const root = tempDir("icon-");
    write(root, "favicon.svg", "<svg/>");
    const icons = createProjectIcons();
    expect(await icons.get(project(root))).toBe(
      `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
    );
    expect(await icons.get(project(root, "scratch"))).toBeNull();
  });

  it("keys the cache on the user's icon path too", async () => {
    const root = tempDir("icon-");
    write(root, "a.png", "a");
    write(root, "b.png", "b");
    const icons = createProjectIcons();
    const a = await icons.get({ ...project(root), iconPath: "a.png" });
    const b = await icons.get({ ...project(root), iconPath: "b.png" });
    expect(a).not.toBe(b);
  });

  it("remembers a miss only briefly", async () => {
    const root = tempDir("icon-");
    let now = 0;
    const icons = createProjectIcons(() => now);
    expect(await icons.get(project(root))).toBeNull();
    write(root, "favicon.png", "png");
    expect(await icons.get(project(root))).toBeNull();
    now += 61_000;
    expect(await icons.get(project(root))).toMatch(/^data:image\/png;base64,/);
  });
});
