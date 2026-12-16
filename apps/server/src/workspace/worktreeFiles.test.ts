import { mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { copyIntoWorktree, parseCopyList } from "./worktreeFiles.ts";

describe("parseCopyList", () => {
  it("drops blank lines and comments", () => {
    expect(parseCopyList(" .env \n\n# local\nconfig/local.json\n")).toEqual([
      ".env",
      "config/local.json",
    ]);
  });
});

describe("copyIntoWorktree", () => {
  it("copies files and directories, keeps existing files and skips missing ones", async () => {
    const project = tempDir("ade-copy-src-");
    const worktree = tempDir("ade-copy-dst-");
    writeFileSync(join(project, ".env"), "TOKEN=1\n");
    mkdirSync(join(project, "cfg", "deep"), { recursive: true });
    writeFileSync(join(project, "cfg", "a.json"), "{}\n");
    writeFileSync(join(project, "cfg", "deep", "b.json"), "{}\n");
    writeFileSync(join(project, "tracked.txt"), "from project\n");
    writeFileSync(join(worktree, "tracked.txt"), "from worktree\n");
    const result = await copyIntoWorktree(project, worktree, ".env\ncfg\ntracked.txt\nmissing.txt");
    expect(result).toEqual({
      copied: [".env", "cfg", "tracked.txt"],
      skipped: ["missing.txt"],
    });
    expect(readFileSync(join(worktree, ".env"), "utf8")).toBe("TOKEN=1\n");
    expect(readFileSync(join(worktree, "cfg", "deep", "b.json"), "utf8")).toBe("{}\n");
    expect(readFileSync(join(worktree, "tracked.txt"), "utf8")).toBe("from worktree\n");
  });

  it("refuses paths outside the project, .git and symlinks that leave it", async () => {
    const outside = tempDir("ade-copy-outside-");
    writeFileSync(join(outside, "secret"), "x\n");
    const project = tempDir("ade-copy-src-");
    mkdirSync(join(project, ".git"));
    writeFileSync(join(project, ".git", "config"), "x\n");
    symlinkSync(join(outside, "secret"), join(project, "link"));
    const worktree = tempDir("ade-copy-dst-");
    const result = await copyIntoWorktree(
      project,
      worktree,
      `../${outside.split("/").pop()}/secret\n/etc/hosts\n.git/config\nlink\n.`,
    );
    expect(result.copied).toEqual([]);
    expect(result.skipped).toHaveLength(5);
    expect(existsSync(join(worktree, "link"))).toBe(false);
    expect(existsSync(join(worktree, ".git"))).toBe(false);
  });
});
