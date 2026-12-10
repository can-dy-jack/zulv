import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { expandHome, listDirectory } from "./directories.ts";
import { RpcError } from "../errors.ts";

describe("listDirectory", () => {
  it("lists only sub-directories, sorted naturally, with git detection and symlinked dirs", async () => {
    const dir = tempDir("ade-dir-");
    mkdirSync(join(dir, "b10"));
    mkdirSync(join(dir, "b2"));
    mkdirSync(join(dir, "Alpha"));
    mkdirSync(join(dir, "repo", ".git"), { recursive: true });
    mkdirSync(join(dir, ".hidden"));
    writeFileSync(join(dir, "file.txt"), "x");
    symlinkSync(join(dir, "b2"), join(dir, "link"));
    symlinkSync(join(dir, "file.txt"), join(dir, "filelink"));

    const listing = await listDirectory(dir);
    expect(listing.path).toBe(dir);
    expect(listing.parent).toBe(dirname(dir));
    expect(listing.entries.map((entry) => entry.name)).toEqual([
      ".hidden",
      "Alpha",
      "b2",
      "b10",
      "link",
      "repo",
    ]);
    expect(listing.entries.find((entry) => entry.name === "repo")).toEqual({
      name: "repo",
      path: join(dir, "repo"),
      isGit: true,
    });
    expect(listing.entries.find((entry) => entry.name === "b2")?.isGit).toBe(false);
    expect(listing.truncated).toBe(false);
  });

  it("defaults to the home directory and expands ~", async () => {
    expect((await listDirectory()).path).toBe((await listDirectory("~")).path);
    expect(expandHome("~/x")).toBe(join(homedir(), "x"));
    expect(expandHome("/a/~")).toBe("/a/~");
  });

  it("has no parent at the root", async () => {
    expect((await listDirectory("/")).parent).toBeNull();
  });

  it("rejects missing paths and files", async () => {
    const dir = tempDir("ade-dir-");
    writeFileSync(join(dir, "f"), "x");
    for (const path of [join(dir, "missing"), join(dir, "f")])
      await expect(listDirectory(path)).rejects.toBeInstanceOf(RpcError);
    await expect(listDirectory(join(dir, "missing"))).rejects.toMatchObject({
      code: "invalid",
      ref: { key: "directory.notFound" },
    });
  });
});
