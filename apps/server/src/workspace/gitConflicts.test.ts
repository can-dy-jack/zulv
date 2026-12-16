import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { resolveConflict, runOperation } from "./gitConflicts.ts";
import { getGitStatus } from "./gitStatus.ts";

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

/** main 和 feature 都改了 a.txt(冲突)和各自的别的文件。 */
function diverged() {
  const dir = tempDir("ade-conflict-");
  sh(dir, "init", "-q", "-b", "main");
  commit(dir, "a.txt", "one\n", "init");
  sh(dir, "checkout", "-q", "-b", "feature");
  commit(dir, "a.txt", "feature\n", "feature a");
  sh(dir, "checkout", "-q", "main");
  commit(dir, "a.txt", "main\n", "main a");
  return dir;
}

const mergeFeature = (dir: string) => {
  try {
    sh(dir, "merge", "feature");
  } catch {
    // 冲突时退出码非 0
  }
};

describe("resolveConflict and runOperation on a merge", () => {
  it("takes one side, then continues with a merge commit", async () => {
    const dir = diverged();
    mergeFeature(dir);
    await expect(runOperation(dir, "continue")).rejects.toMatchObject({
      message: expect.stringContaining("a.txt"),
    });
    await resolveConflict(dir, { path: "a.txt", side: "theirs" });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("feature\n");
    expect(await runOperation(dir, "continue")).toEqual({ done: true });
    expect((await getGitStatus(dir)).operation).toBeNull();
    expect(sh(dir, "rev-list", "--parents", "-n1", "HEAD").split(" ")).toHaveLength(3);
  });

  it("marks a hand-edited file as resolved, but not while it still has markers", async () => {
    const dir = diverged();
    mergeFeature(dir);
    await expect(resolveConflict(dir, { path: "a.txt", side: "mark" })).rejects.toMatchObject({
      message: expect.stringContaining("conflict markers"),
    });
    writeFileSync(join(dir, "a.txt"), "both\n");
    await resolveConflict(dir, { path: "a.txt", side: "mark" });
    expect((await getGitStatus(dir)).counts.conflicted).toBe(0);
    await runOperation(dir, "continue");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("both\n");
  });

  it("aborts, and refuses to skip a merge or to act with nothing in progress", async () => {
    const dir = diverged();
    await expect(runOperation(dir, "abort")).rejects.toMatchObject({ code: "rejected" });
    mergeFeature(dir);
    await expect(runOperation(dir, "skip")).rejects.toMatchObject({ code: "invalid" });
    expect(await runOperation(dir, "abort")).toEqual({ done: true });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("main\n");
    await expect(resolveConflict(dir, { path: "a.txt", side: "ours" })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(resolveConflict(dir, { path: "../x", side: "ours" })).rejects.toMatchObject({
      code: "invalid",
    });
  });
});

describe("runOperation on a rebase", () => {
  it("stops again on the next conflicting commit and finishes after both are resolved", async () => {
    const dir = tempDir("ade-rebase-");
    sh(dir, "init", "-q", "-b", "main");
    commit(dir, "a.txt", "one\n", "init");
    sh(dir, "checkout", "-q", "-b", "feature");
    commit(dir, "a.txt", "f1\n", "f1");
    commit(dir, "a.txt", "f2\n", "f2");
    sh(dir, "checkout", "-q", "main");
    commit(dir, "a.txt", "main\n", "main");
    sh(dir, "checkout", "-q", "feature");
    try {
      sh(dir, "rebase", "main");
    } catch {
      // 冲突
    }
    expect((await getGitStatus(dir)).operation).toBe("rebase");
    await resolveConflict(dir, { path: "a.txt", side: "mark" }).catch(() => {});
    writeFileSync(join(dir, "a.txt"), "resolved 1\n");
    await resolveConflict(dir, { path: "a.txt", side: "mark" });
    expect(await runOperation(dir, "continue")).toEqual({ done: false });
    writeFileSync(join(dir, "a.txt"), "resolved 2\n");
    await resolveConflict(dir, { path: "a.txt", side: "mark" });
    expect(await runOperation(dir, "continue")).toEqual({ done: true });
    expect(sh(dir, "log", "--format=%s", "-3")).toBe("f2\nf1\nmain");
  });

  it("can abort a rebase", async () => {
    const dir = tempDir("ade-rebase-");
    sh(dir, "init", "-q", "-b", "main");
    commit(dir, "a.txt", "one\n", "init");
    sh(dir, "checkout", "-q", "-b", "feature");
    commit(dir, "a.txt", "f1\n", "f1");
    sh(dir, "checkout", "-q", "main");
    commit(dir, "a.txt", "main\n", "main");
    sh(dir, "checkout", "-q", "feature");
    try {
      sh(dir, "rebase", "main");
    } catch {
      // 冲突
    }
    expect(await runOperation(dir, "abort")).toEqual({ done: true });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("f1\n");
  });
});
