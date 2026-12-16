import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { getGitStatus } from "./gitStatus.ts";
import { ensureWorktree } from "./worktree.ts";
import { listBranches, mergeIntoBase, updateFromBase } from "./worktreeMerge.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

const commit = (dir: string, file: string, text: string, message = `edit ${file}`) => {
  writeFileSync(join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", message);
};

async function setup() {
  const repo = tempDir("ade-merge-repo-");
  sh(repo, "init", "-q", "-b", "main");
  commit(repo, "a.txt", "one\n", "init");
  const worktree = {
    path: join(tempDir("ade-merge-root-"), "p", "t1"),
    branch: "feature/x",
    baseBranch: "main",
  };
  await ensureWorktree(repo, "t1", worktree);
  return { repo, worktree, tempRoot: tempDir("ade-merge-tmp-") };
}

const input = (
  ctx: Awaited<ReturnType<typeof setup>>,
  strategy: "merge" | "squash" | "ff",
  message?: string,
) => ({
  repo: ctx.repo,
  worktree: ctx.worktree.path,
  branch: ctx.worktree.branch,
  baseBranch: "main",
  strategy,
  message,
  tempRoot: ctx.tempRoot,
});

describe("listBranches", () => {
  it("puts the current branch first and lists remote branches after the local ones", async () => {
    const remote = tempDir("ade-merge-remote-");
    sh(remote, "init", "-q", "--bare", "-b", "main");
    const repo = tempDir("ade-merge-repo-");
    sh(repo, "init", "-q", "-b", "main");
    commit(repo, "a.txt", "x\n", "init");
    sh(repo, "remote", "add", "origin", remote);
    sh(repo, "push", "-q", "-u", "origin", "main");
    sh(repo, "branch", "other");
    sh(repo, "checkout", "-q", "other");
    const list = await listBranches(repo);
    expect(list.current).toBe("other");
    expect(list.branches.map((b) => `${b.kind}:${b.name}`)).toEqual([
      "local:other",
      "local:main",
      "remote:origin/main",
    ]);
  });
});

describe("updateFromBase", () => {
  it("merges the base into the branch, reports up to date, and stops on conflicts", async () => {
    const ctx = await setup();
    expect(await updateFromBase(ctx.worktree.path, "main")).toEqual({
      conflicts: false,
      upToDate: true,
    });
    commit(ctx.repo, "b.txt", "b\n");
    expect(await updateFromBase(ctx.worktree.path, "main")).toEqual({
      conflicts: false,
      upToDate: false,
    });
    expect(existsSync(join(ctx.worktree.path, "b.txt"))).toBe(true);
    expect(await getGitStatus(ctx.worktree.path, { baseBranch: "main" })).toMatchObject({
      baseBehind: 0,
    });

    commit(ctx.repo, "a.txt", "main side\n");
    commit(ctx.worktree.path, "a.txt", "branch side\n");
    expect(await updateFromBase(ctx.worktree.path, "main")).toEqual({
      conflicts: true,
      upToDate: false,
    });
    expect(await getGitStatus(ctx.worktree.path)).toMatchObject({
      operation: "merge",
      counts: { conflicted: 1 },
    });
  });

  it("writes the usual merge commit message when both sides have moved", async () => {
    const ctx = await setup();
    commit(ctx.worktree.path, "mine.txt", "m\n");
    commit(ctx.repo, "theirs.txt", "t\n");
    await updateFromBase(ctx.worktree.path, "main");
    expect(sh(ctx.worktree.path, "log", "-1", "--format=%s")).toBe(
      "Merge branch 'main' into feature/x",
    );
  });

  it("refuses with uncommitted changes or an unknown base", async () => {
    const ctx = await setup();
    writeFileSync(join(ctx.worktree.path, "dirty.txt"), "x\n");
    await expect(updateFromBase(ctx.worktree.path, "main")).rejects.toMatchObject({
      code: "rejected",
      message: expect.stringContaining("Commit or discard"),
    });
    await expect(updateFromBase(ctx.worktree.path, "nope")).rejects.toMatchObject({
      message: expect.stringContaining("not found"),
    });
  });
});

describe("mergeIntoBase", () => {
  it("merges with a merge commit into the checked out base branch", async () => {
    const ctx = await setup();
    commit(ctx.worktree.path, "feature.txt", "f\n");
    const { sha } = await mergeIntoBase(input(ctx, "merge", "Merge feature"));
    expect(sh(ctx.repo, "rev-parse", "--short", "HEAD")).toBe(sha);
    expect(sh(ctx.repo, "log", "-1", "--format=%s")).toBe("Merge feature");
    expect(sh(ctx.repo, "rev-list", "--parents", "-n1", "HEAD").split(" ")).toHaveLength(3);
    expect(readFileSync(join(ctx.repo, "feature.txt"), "utf8")).toBe("f\n");
    expect(await getGitStatus(ctx.worktree.path, { baseBranch: "main" })).toMatchObject({
      baseAhead: 0,
    });
  });

  it("squashes into one commit with the given message", async () => {
    const ctx = await setup();
    commit(ctx.worktree.path, "f1.txt", "1\n");
    commit(ctx.worktree.path, "f2.txt", "2\n");
    await mergeIntoBase(input(ctx, "squash", "Add f1 and f2"));
    expect(sh(ctx.repo, "log", "--format=%s", "-2")).toBe("Add f1 and f2\ninit");
    expect(existsSync(join(ctx.repo, "f2.txt"))).toBe(true);
  });

  it("fast-forwards only when the base has not moved", async () => {
    const ctx = await setup();
    commit(ctx.worktree.path, "f.txt", "f\n");
    commit(ctx.repo, "other.txt", "o\n");
    await expect(mergeIntoBase(input(ctx, "ff"))).rejects.toMatchObject({
      message: expect.stringContaining("fast-forwarded"),
    });
    await updateFromBase(ctx.worktree.path, "main");
    await mergeIntoBase(input(ctx, "ff"));
    expect(existsSync(join(ctx.repo, "f.txt"))).toBe(true);
  });

  it("merges through a temporary worktree when nobody has the base checked out", async () => {
    const ctx = await setup();
    sh(ctx.repo, "checkout", "-q", "-b", "elsewhere");
    commit(ctx.worktree.path, "f.txt", "f\n");
    await mergeIntoBase(input(ctx, "merge"));
    expect(sh(ctx.repo, "show", "main:f.txt")).toBe("f");
    expect(sh(ctx.repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    expect(sh(ctx.repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("elsewhere");
  });

  it("undoes a conflicting merge completely and names the files", async () => {
    const ctx = await setup();
    commit(ctx.repo, "a.txt", "main side\n");
    commit(ctx.worktree.path, "a.txt", "branch side\n");
    const before = sh(ctx.repo, "rev-parse", "HEAD");
    for (const strategy of ["merge", "squash"] as const)
      await expect(mergeIntoBase(input(ctx, strategy))).rejects.toMatchObject({
        message: expect.stringContaining("a.txt"),
      });
    expect(sh(ctx.repo, "rev-parse", "HEAD")).toBe(before);
    expect(sh(ctx.repo, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(ctx.repo, "a.txt"), "utf8")).toBe("main side\n");
  });

  it("refuses a dirty target, a dirty worktree, nothing to merge and a remote base", async () => {
    const ctx = await setup();
    await expect(mergeIntoBase(input(ctx, "merge"))).rejects.toMatchObject({
      message: expect.stringContaining("nothing to merge"),
    });
    commit(ctx.worktree.path, "f.txt", "f\n");
    writeFileSync(join(ctx.repo, "a.txt"), "dirty\n");
    await expect(mergeIntoBase(input(ctx, "merge"))).rejects.toMatchObject({
      message: expect.stringContaining("uncommitted changes"),
    });
    sh(ctx.repo, "checkout", "--", "a.txt");
    writeFileSync(join(ctx.worktree.path, "wip.txt"), "x\n");
    await expect(mergeIntoBase(input(ctx, "merge"))).rejects.toMatchObject({
      message: expect.stringContaining("Commit or discard"),
    });
    await expect(
      mergeIntoBase({ ...input(ctx, "merge"), baseBranch: "origin/main" }),
    ).rejects.toMatchObject({ message: expect.stringContaining("not found") });
  });
});
