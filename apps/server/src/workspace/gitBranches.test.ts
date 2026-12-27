import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { deleteBranch, sharesWorkingTree, switchBranch } from "./gitBranches.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

function repo() {
  const dir = tempDir("ade-switch-");
  sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

describe("sharesWorkingTree", () => {
  it("counts subdirectories of the same repository, not other repositories or worktrees", async () => {
    const dir = repo();
    mkdirSync(join(dir, "sub"));
    const worktree = join(tempDir("ade-switch-wt-"), "wt");
    sh(dir, "worktree", "add", "-q", "-b", "wt", worktree);
    expect(await sharesWorkingTree(dir, [join(dir, "sub")])).toBe(true);
    expect(await sharesWorkingTree(join(dir, "sub"), [dir])).toBe(true);
    expect(await sharesWorkingTree(dir, [repo(), worktree, join(dir, "missing")])).toBe(false);
  });
});

describe("switchBranch", () => {
  it("creates a branch from another one and switches back and forth", async () => {
    const dir = repo();
    sh(dir, "branch", "develop");
    expect(await switchBranch(dir, { branch: "feature/x", create: true, from: "develop" })).toEqual(
      {
        branch: "feature/x",
      },
    );
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/x");
    await switchBranch(dir, { branch: "main", create: false });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    await expect(switchBranch(dir, { branch: "main", create: true })).rejects.toMatchObject({
      message: expect.stringContaining("already exists"),
    });
  });

  it("carries compatible changes over and refuses conflicting ones", async () => {
    const dir = repo();
    sh(dir, "checkout", "-q", "-b", "other");
    writeFileSync(join(dir, "a.txt"), "other\n");
    sh(dir, "commit", "-q", "-am", "other");
    sh(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "b.txt"), "untracked\n");
    await switchBranch(dir, { branch: "other", create: false });
    expect(readFileSync(join(dir, "b.txt"), "utf8")).toBe("untracked\n");
    await switchBranch(dir, { branch: "main", create: false });
    writeFileSync(join(dir, "a.txt"), "local edit\n");
    await expect(switchBranch(dir, { branch: "other", create: false })).rejects.toMatchObject({
      code: "rejected",
    });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("switches to a remote branch by creating a tracking branch", async () => {
    const remote = tempDir("ade-switch-remote-");
    sh(remote, "init", "-q", "--bare", "-b", "main");
    const dir = repo();
    sh(dir, "remote", "add", "origin", remote);
    sh(dir, "push", "-q", "origin", "main:feature");
    sh(dir, "fetch", "-q");
    expect(await switchBranch(dir, { branch: "origin/feature", create: false })).toEqual({
      branch: "feature",
    });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "@{u}")).toBe("origin/feature");
    await switchBranch(dir, { branch: "main", create: false });
    await switchBranch(dir, { branch: "origin/feature", create: false });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature");
  });

  it("rejects unsafe or unknown names and anything while a merge is in progress", async () => {
    const dir = repo();
    await expect(switchBranch(dir, { branch: "--evil", create: false })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(switchBranch(dir, { branch: "nope", create: false })).rejects.toMatchObject({
      message: expect.stringContaining("not found"),
    });
    sh(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "a.txt"), "f\n");
    sh(dir, "commit", "-q", "-am", "f");
    sh(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "a.txt"), "m\n");
    sh(dir, "commit", "-q", "-am", "m");
    try {
      sh(dir, "merge", "feature");
    } catch {
      // 冲突
    }
    await expect(switchBranch(dir, { branch: "feature", create: false })).rejects.toMatchObject({
      message: expect.stringContaining("merge is in progress"),
    });
  });
});

describe("deleteBranch", () => {
  const none = new Set<string>();

  it("deletes a merged branch and reports where it pointed", async () => {
    const dir = repo();
    sh(dir, "branch", "done");
    const sha = sh(dir, "rev-parse", "done");
    expect(
      await deleteBranch(dir, { branch: "done", force: false, protectedBranches: none }),
    ).toEqual({
      deleted: true,
      notMerged: false,
      was: sha,
    });
    expect(sh(dir, "branch", "--list", "done")).toBe("");
  });

  it("asks before dropping unmerged commits, and force really deletes", async () => {
    const dir = repo();
    sh(dir, "checkout", "-q", "-b", "wip");
    writeFileSync(join(dir, "w.txt"), "w\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "wip");
    sh(dir, "checkout", "-q", "main");
    const first = await deleteBranch(dir, { branch: "wip", force: false, protectedBranches: none });
    expect(first).toMatchObject({ deleted: false, notMerged: true });
    expect(sh(dir, "branch", "--list", "wip")).toContain("wip");
    const forced = await deleteBranch(dir, { branch: "wip", force: true, protectedBranches: none });
    expect(forced.deleted).toBe(true);
    // 删错了可以按返回的提交找回
    sh(dir, "branch", "wip", forced.was!);
    expect(sh(dir, "log", "-1", "--format=%s", "wip")).toBe("wip");
  });

  it("refuses the current branch, a thread's worktree branch, unknown and unsafe names", async () => {
    const dir = repo();
    sh(dir, "branch", "zulv/abc");
    await expect(
      deleteBranch(dir, { branch: "main", force: true, protectedBranches: none }),
    ).rejects.toMatchObject({ message: expect.stringContaining("current branch") });
    await expect(
      deleteBranch(dir, {
        branch: "zulv/abc",
        force: true,
        protectedBranches: new Set(["zulv/abc"]),
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("worktree") });
    await expect(
      deleteBranch(dir, { branch: "nope", force: false, protectedBranches: none }),
    ).rejects.toMatchObject({ message: expect.stringContaining("not found") });
    await expect(
      deleteBranch(dir, { branch: "--evil", force: true, protectedBranches: none }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("leaves a branch that another worktree has checked out to git to refuse", async () => {
    const dir = repo();
    const other = tempDir("ade-delete-wt-");
    sh(dir, "worktree", "add", "-q", "-b", "elsewhere", join(other, "w"));
    await expect(
      deleteBranch(dir, { branch: "elsewhere", force: true, protectedBranches: none }),
    ).rejects.toMatchObject({ code: "rejected" });
  });
});
