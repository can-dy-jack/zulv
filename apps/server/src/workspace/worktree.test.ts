import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { ensureWorktree, removeWorktree, worktreeBaseRef, worktreeInfo } from "./worktree.ts";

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

const wt = (threadId: string) => ({
  path: join(tempDir("ade-wt-root-"), "p", threadId),
  branch: `zulv/${threadId}`,
});

describe("removeWorktree teardown", () => {
  it("runs the teardown command inside the worktree first, and still removes it when it fails", async () => {
    const repo = makeRepo();
    const worktree = wt("t-td");
    await ensureWorktree(repo, "t-td", worktree);
    const root = join(worktree.path, "..", "..");
    await removeWorktree(repo, "t-td", worktree, root, {
      teardown:
        'pwd > "$ZULV_PROJECT_ROOT/torn-down.txt"; echo "$ZULV_PORT" >> "$ZULV_PROJECT_ROOT/torn-down.txt"',
    });
    expect(existsSync(worktree.path)).toBe(false);
    const lines = readFileSync(join(repo, "torn-down.txt"), "utf8").trim().split("\n");
    expect(lines[0]).toContain("t-td");
    expect(Number(lines[1])).toBeGreaterThanOrEqual(30000);

    const again = wt("t-td2");
    await ensureWorktree(repo, "t-td2", again);
    await removeWorktree(repo, "t-td2", again, join(again.path, "..", ".."), {
      teardown: "exit 3",
    });
    expect(existsSync(again.path)).toBe(false);
  });
});

describe("ensureWorktree", () => {
  it("creates a worktree on a new branch from HEAD, and is idempotent", async () => {
    const repo = makeRepo();
    const worktree = wt("t1");

    expect(await ensureWorktree(repo, "t1", worktree)).toEqual({ created: true });
    expect(await ensureWorktree(repo, "t1", worktree)).toEqual({ created: false });

    expect(existsSync(join(worktree.path, "a.txt"))).toBe(true);
    expect(sh(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("zulv/t1");
    expect(sh(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    // 起点记在隐藏 ref 上:整分支 diff 的对比基准
    expect(sh(repo, "rev-parse", worktreeBaseRef("t1"))).toBe(sh(repo, "rev-parse", "HEAD"));
  });

  it("cuts the branch from the chosen base branch, without tracking it", async () => {
    const repo = makeRepo();
    sh(repo, "checkout", "-q", "-b", "develop");
    writeFileSync(join(repo, "dev.txt"), "dev\n");
    sh(repo, "add", "-A");
    sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "dev");
    sh(repo, "checkout", "-q", "main");
    const worktree = { ...wt("t-base"), branch: "feature/login", baseBranch: "develop" };

    await ensureWorktree(repo, "t-base", worktree);

    expect(existsSync(join(worktree.path, "dev.txt"))).toBe(true);
    expect(sh(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/login");
    expect(sh(repo, "rev-parse", worktreeBaseRef("t-base"))).toBe(sh(repo, "rev-parse", "develop"));
    // 没设 upstream:`config --get` 查不到会退出 1
    expect(() => sh(repo, "config", "--get", "branch.feature/login.merge")).toThrow();
  });

  it("starts from a remote branch and fails clearly for an unknown base", async () => {
    const remote = tempDir("ade-wt-remote-");
    sh(remote, "init", "-q", "--bare", "-b", "main");
    const repo = makeRepo();
    sh(repo, "remote", "add", "origin", remote);
    sh(repo, "push", "-q", "origin", "main");
    sh(repo, "fetch", "-q");
    const worktree = { ...wt("t-remote"), baseBranch: "origin/main" };
    await ensureWorktree(repo, "t-remote", worktree);
    expect(sh(worktree.path, "rev-parse", "HEAD")).toBe(sh(repo, "rev-parse", "origin/main"));

    await expect(
      ensureWorktree(repo, "t-bad", { ...wt("t-bad"), baseBranch: "nope" }),
    ).rejects.toThrow('The base branch "nope" was not found.');
  });

  it("refuses to adopt an existing branch under a custom name, but reuses its own after a delete", async () => {
    const repo = makeRepo();
    sh(repo, "branch", "someones-branch");
    await expect(
      ensureWorktree(repo, "t-own", { ...wt("t-own"), branch: "someones-branch" }),
    ).rejects.toThrow("already exists");

    const worktree = { ...wt("t-own2"), branch: "mine/feature" };
    await ensureWorktree(repo, "t-own2", worktree);
    sh(repo, "worktree", "remove", "--force", worktree.path);
    expect(await ensureWorktree(repo, "t-own2", worktree)).toEqual({ created: false });
    expect(sh(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("mine/feature");
  });

  it("reuses an existing branch when the worktree directory is gone", async () => {
    const repo = makeRepo();
    const worktree = wt("t2");
    await ensureWorktree(repo, "t2", worktree);
    sh(repo, "worktree", "remove", "--force", worktree.path);

    expect(await ensureWorktree(repo, "t2", worktree)).toEqual({ created: false });
    expect(sh(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("zulv/t2");
  });

  it("recovers when the directory was deleted by hand but git still lists it", async () => {
    const repo = makeRepo();
    const worktree = wt("t3");
    await ensureWorktree(repo, "t3", worktree);
    execFileSync("rm", ["-rf", worktree.path]);

    await ensureWorktree(repo, "t3", worktree);

    expect(existsSync(join(worktree.path, "a.txt"))).toBe(true);
  });

  it("recovers the same way under a non-English locale", async () => {
    const repo = makeRepo();
    const worktree = wt("t3l");
    await ensureWorktree(repo, "t3l", worktree);
    execFileSync("rm", ["-rf", worktree.path]);
    // 分支已存在;在中文 locale 下 git 的报错文案是中文,判断不依赖文案才能恢复
    execFileSync("git", ["status", "--porcelain"], {
      cwd: repo,
      env: { ...process.env, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" },
    });

    await ensureWorktree(repo, "t3l", worktree);

    expect(existsSync(join(worktree.path, "a.txt"))).toBe(true);
  });

  it("serves concurrent creations of the same worktree from a single checkout", async () => {
    const repo = makeRepo();
    const worktree = wt("t5");

    const [first, second] = await Promise.all([
      ensureWorktree(repo, "t5", worktree),
      ensureWorktree(repo, "t5", worktree),
    ]);

    // 两个调用共享同一次创建,都报告 created(创建后脚本由 ensureThreadCwd 一级保证只跑一次)
    expect(first).toEqual({ created: true });
    expect(second).toEqual({ created: true });
    expect(existsSync(join(worktree.path, "a.txt"))).toBe(true);
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
  });

  it("explains why it failed in a repository without commits", async () => {
    const repo = tempDir("ade-wt-empty-");
    sh(repo, "init", "-q", "-b", "main");
    await expect(ensureWorktree(repo, "t4", wt("t4"))).rejects.toThrow(/HEAD|reference|commit/i);
  });
});

describe("worktreeInfo", () => {
  it("counts uncommitted files and commits that no other branch or remote has", async () => {
    const repo = makeRepo();
    const worktree = wt("t");
    await ensureWorktree(repo, "t", worktree);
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

  it("does not change when the project's own checkout moves or switches branches", async () => {
    const repo = makeRepo();
    const worktree = wt("t6");
    await ensureWorktree(repo, "t6", worktree);
    writeFileSync(join(worktree.path, "b.txt"), "x\n");
    sh(worktree.path, "add", "-A");
    sh(worktree.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "work");
    expect((await worktreeInfo(repo, worktree)).commitsAhead).toBe(1);

    // 用户在主仓库切到别的分支并继续提交:数字不该变
    sh(repo, "checkout", "-q", "-b", "other");
    writeFileSync(join(repo, "elsewhere.txt"), "z\n");
    sh(repo, "add", "-A");
    sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "elsewhere");
    expect((await worktreeInfo(repo, worktree)).commitsAhead).toBe(1);
  });

  it("drops to zero once the work lands on another branch", async () => {
    const repo = makeRepo();
    const worktree = wt("t7");
    await ensureWorktree(repo, "t7", worktree);
    writeFileSync(join(worktree.path, "b.txt"), "x\n");
    sh(worktree.path, "add", "-A");
    sh(worktree.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "work");
    expect((await worktreeInfo(repo, worktree)).commitsAhead).toBe(1);

    sh(repo, "merge", "-q", "-m", "m", sh(repo, "rev-parse", "zulv/t7"));
    expect((await worktreeInfo(repo, worktree)).commitsAhead).toBe(0);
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
  it("removes the directory, the branch and the base ref, even with uncommitted work, and is idempotent", async () => {
    const repo = makeRepo();
    const root = tempDir("ade-wt-root-");
    const worktree = { path: join(root, "p", "t"), branch: "zulv/t" };
    await ensureWorktree(repo, "t", worktree);
    writeFileSync(join(worktree.path, "dirty.txt"), "unsaved\n");
    expect(sh(repo, "rev-parse", "--verify", "--quiet", worktreeBaseRef("t")).trim()).not.toBe("");

    await removeWorktree(repo, "t", worktree, root);
    await removeWorktree(repo, "t", worktree, root);

    expect(existsSync(worktree.path)).toBe(false);
    expect(sh(repo, "branch", "--list", "zulv/t")).toBe("");
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(sh(repo, "for-each-ref", worktreeBaseRef("t"))).toBe("");
  });

  it("works when the branch was already deleted by hand", async () => {
    const repo = makeRepo();
    const root = tempDir("ade-wt-root-");
    const worktree = { path: join(root, "p", "t8"), branch: "zulv/t8" };
    await ensureWorktree(repo, "t8", worktree);
    sh(repo, "worktree", "remove", "--force", worktree.path);
    sh(repo, "branch", "-D", "zulv/t8");

    await removeWorktree(repo, "t8", worktree, root);

    expect(existsSync(worktree.path)).toBe(false);
  });

  it("refuses to touch anything outside the worktree root", async () => {
    const repo = makeRepo();
    const outside = tempDir("ade-outside-");
    writeFileSync(join(outside, "precious.txt"), "keep\n");
    await expect(
      removeWorktree(repo, "t9", { path: outside, branch: "zulv/x" }, tempDir("ade-wt-root-")),
    ).rejects.toThrow(/outside/);
    expect(existsSync(join(outside, "precious.txt"))).toBe(true);
  });
});
