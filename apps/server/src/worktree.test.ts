import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../test/helpers.ts";
import { ensureWorktree, removeWorktree, worktreeInfo } from "./worktree.ts";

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

describe("worktreeInfo", () => {
  it("counts uncommitted files and commits that are not on the project's HEAD", async () => {
    const repo = makeRepo();
    const root = tempDir("ade-wt-root-");
    const worktree = { path: join(root, "p", "t"), branch: "zulv/t" };
    await ensureWorktree(repo, worktree);
    expect(await worktreeInfo(repo, worktree)).toEqual({
      exists: true,
      changedFiles: 0,
      commitsAhead: 0,
    });

    writeFileSync(join(worktree.path, "new.txt"), "x\n");
    writeFileSync(join(worktree.path, "a.txt"), "changed\n");
    expect((await worktreeInfo(repo, worktree)).changedFiles).toBe(2);

    sh(worktree.path, "add", "-A");
    sh(worktree.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "work");
    writeFileSync(join(worktree.path, "later.txt"), "y\n");
    expect(await worktreeInfo(repo, worktree)).toEqual({
      exists: true,
      changedFiles: 1,
      commitsAhead: 1,
    });
  });

  it("reports a missing directory and a missing branch without failing", async () => {
    const repo = makeRepo();
    expect(
      await worktreeInfo(repo, {
        path: join(tempDir("ade-wt-root-"), "nope"),
        branch: "zulv/none",
      }),
    ).toEqual({ exists: false, changedFiles: 0, commitsAhead: 0 });
  });
});

describe("removeWorktree", () => {
  it("removes the directory and the branch, even with uncommitted work, and is idempotent", async () => {
    const repo = makeRepo();
    const root = tempDir("ade-wt-root-");
    const worktree = { path: join(root, "p", "t"), branch: "zulv/t" };
    await ensureWorktree(repo, worktree);
    writeFileSync(join(worktree.path, "dirty.txt"), "unsaved\n");

    await removeWorktree(repo, worktree, root);
    await removeWorktree(repo, worktree, root);

    expect(existsSync(worktree.path)).toBe(false);
    expect(sh(repo, "branch", "--list", "zulv/t")).toBe("");
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });

  it("refuses to touch anything outside the worktree root", async () => {
    const repo = makeRepo();
    const outside = tempDir("ade-outside-");
    writeFileSync(join(outside, "precious.txt"), "keep\n");
    await expect(
      removeWorktree(repo, { path: outside, branch: "zulv/x" }, tempDir("ade-wt-root-")),
    ).rejects.toThrow(/outside/);
    expect(existsSync(join(outside, "precious.txt"))).toBe(true);
  });
});
