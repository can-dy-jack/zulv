import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../test/helpers.ts";
import { ensureWorktree } from "./worktree.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();

function makeRepo() {
  const dir = tempDir("ade-wt-repo-");
  sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  return dir;
}

describe("ensureWorktree", () => {
  it("creates a worktree on a new branch from HEAD, and is idempotent", async () => {
    const repo = makeRepo();
    const worktree = { path: join(tempDir("ade-wt-root-"), "p", "t1"), branch: "zulv/t1" };

    await ensureWorktree(repo, worktree);
    await ensureWorktree(repo, worktree);

    expect(existsSync(join(worktree.path, "a.txt"))).toBe(true);
    expect(sh(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("zulv/t1");
    expect(sh(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
  });

  it("reuses an existing branch when the worktree directory is gone", async () => {
    const repo = makeRepo();
    const worktree = { path: join(tempDir("ade-wt-root-"), "p", "t2"), branch: "zulv/t2" };
    await ensureWorktree(repo, worktree);
    sh(repo, "worktree", "remove", "--force", worktree.path);

    await ensureWorktree(repo, worktree);

    expect(sh(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("zulv/t2");
  });

  it("recovers when the directory was deleted by hand but git still lists it", async () => {
    const repo = makeRepo();
    const worktree = { path: join(tempDir("ade-wt-root-"), "p", "t3"), branch: "zulv/t3" };
    await ensureWorktree(repo, worktree);
    execFileSync("rm", ["-rf", worktree.path]);

    await ensureWorktree(repo, worktree);

    expect(existsSync(join(worktree.path, "a.txt"))).toBe(true);
  });

  it("explains why it failed in a repository without commits", async () => {
    const repo = tempDir("ade-wt-empty-");
    sh(repo, "init", "-q", "-b", "main");
    await expect(
      ensureWorktree(repo, { path: join(tempDir("ade-wt-root-"), "p", "t4"), branch: "zulv/t4" }),
    ).rejects.toThrow(/HEAD|reference|commit/i);
  });
});
