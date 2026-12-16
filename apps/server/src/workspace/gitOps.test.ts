import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { commitChanges, discardChanges, fileDiff, safeRelativePath, setStaged } from "./gitOps.ts";
import { getGitStatus } from "./gitStatus.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

function makeRepo() {
  const dir = tempDir("ade-ops-repo-");
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.name", "t");
  sh(dir, "config", "user.email", "t@t");
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, "b.txt"), "two\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

const kinds = async (cwd: string) =>
  Object.fromEntries(
    (await getGitStatus(cwd)).files.map((file) => [file.path, [file.staged, file.unstaged]]),
  );

describe("safeRelativePath", () => {
  it("accepts relative paths and rejects anything that leaves the workspace", () => {
    expect(safeRelativePath("a/b.txt")).toBe("a/b.txt");
    expect(safeRelativePath("dir/")).toBe("dir/");
    expect(safeRelativePath("./a.txt")).toBe("a.txt");
    for (const bad of ["", "/etc/passwd", "../x", "a/../../x", "..", "a\0b"])
      expect(() => safeRelativePath(bad)).toThrow();
  });
});

describe("setStaged", () => {
  it("stages and unstages files, deletions and everything at once", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "a.txt"), "changed\n");
    writeFileSync(join(repo, "new.txt"), "n\n");
    execFileSync("rm", [join(repo, "b.txt")]);
    await setStaged(repo, ["a.txt", "b.txt"], true);
    expect(await kinds(repo)).toEqual({
      "a.txt": ["modified", null],
      "b.txt": ["deleted", null],
      "new.txt": [null, "untracked"],
    });
    await setStaged(repo, ["a.txt"], false);
    expect((await kinds(repo))["a.txt"]).toEqual([null, "modified"]);
    await setStaged(repo, null, true);
    expect((await kinds(repo))["new.txt"]).toEqual(["added", null]);
    await setStaged(repo, null, false);
    expect((await kinds(repo))["new.txt"]).toEqual([null, "untracked"]);
  });

  it("treats glob characters in names literally", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "*.md"), "x\n");
    writeFileSync(join(repo, "keep.md"), "y\n");
    await setStaged(repo, ["*.md"], true);
    expect(await kinds(repo)).toEqual({ "*.md": ["added", null], "keep.md": [null, "untracked"] });
  });

  it("unstages in a repository without commits", async () => {
    const repo = tempDir("ade-ops-empty-");
    sh(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "x.txt"), "x\n");
    await setStaged(repo, null, true);
    expect((await kinds(repo))["x.txt"]).toEqual(["added", null]);
    await setStaged(repo, null, false);
    expect((await kinds(repo))["x.txt"]).toEqual([null, "untracked"]);
  });
});

describe("discardChanges", () => {
  it("restores tracked files, removes new and untracked ones, and keeps a recovery snapshot", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "a.txt"), "changed\n");
    await setStaged(repo, ["a.txt"], true);
    writeFileSync(join(repo, "a.txt"), "changed again\n");
    writeFileSync(join(repo, "added.txt"), "n\n");
    await setStaged(repo, ["added.txt"], true);
    mkdirSync(join(repo, "dir"));
    writeFileSync(join(repo, "dir", "u.txt"), "u\n");
    writeFileSync(join(repo, "loose.txt"), "l\n");
    execFileSync("rm", [join(repo, "b.txt")]);

    const ref = "refs/ade/checkpoints/t/discard-1";
    await discardChanges(repo, ["a.txt", "added.txt", "dir/", "b.txt"], ref);

    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
    expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("two\n");
    expect(existsSync(join(repo, "added.txt"))).toBe(false);
    expect(existsSync(join(repo, "dir"))).toBe(false);
    expect(Object.keys(await kinds(repo))).toEqual(["loose.txt"]);
    // 快照里还留着丢掉的内容
    expect(sh(repo, "show", `${ref}:a.txt`)).toBe("changed again");
    expect(sh(repo, "show", `${ref}:dir/u.txt`)).toBe("u");
  });

  it("with the unstaged scope keeps what is staged", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "a.txt"), "staged\n");
    await setStaged(repo, ["a.txt"], true);
    writeFileSync(join(repo, "a.txt"), "unstaged\n");
    writeFileSync(join(repo, "loose.txt"), "l\n");
    await discardChanges(
      repo,
      ["a.txt", "loose.txt"],
      "refs/ade/checkpoints/t/discard-3",
      "unstaged",
    );
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("staged\n");
    expect(await kinds(repo)).toEqual({ "a.txt": ["modified", null] });
    await expect(
      discardChanges(repo, ["a.txt"], "refs/ade/checkpoints/t/discard-4", "unstaged"),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("restores the original of a staged rename", async () => {
    const repo = makeRepo();
    sh(repo, "mv", "a.txt", "renamed.txt");
    await discardChanges(repo, ["renamed.txt"], "refs/ade/checkpoints/t/discard-2");
    expect(existsSync(join(repo, "renamed.txt"))).toBe(false);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
    expect(Object.keys(await kinds(repo))).toEqual([]);
  });

  it("rejects paths that have no changes or escape the workspace", async () => {
    const repo = makeRepo();
    await expect(discardChanges(repo, ["a.txt"], "refs/ade/x")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(discardChanges(repo, ["../x"], "refs/ade/x")).rejects.toMatchObject({
      code: "invalid",
    });
  });
});

describe("commitChanges", () => {
  it("commits what is staged and leaves the rest", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "a.txt"), "changed\n");
    writeFileSync(join(repo, "b.txt"), "other\n");
    await setStaged(repo, ["a.txt"], true);
    const result = await commitChanges(repo, { message: "  change a\n\nbody  ", stageAll: false });
    expect(result.subject).toBe("change a");
    expect(sh(repo, "rev-parse", "--short", "HEAD")).toBe(result.sha);
    expect(sh(repo, "log", "-1", "--format=%B")).toBe("change a\n\nbody");
    expect(await kinds(repo)).toEqual({ "b.txt": [null, "modified"] });
  });

  it("can stage everything first, including in a repository without commits", async () => {
    const repo = tempDir("ade-ops-empty-");
    sh(repo, "init", "-q", "-b", "main");
    sh(repo, "config", "user.name", "t");
    sh(repo, "config", "user.email", "t@t");
    writeFileSync(join(repo, "x.txt"), "x\n");
    await commitChanges(repo, { message: "first", stageAll: true });
    expect(sh(repo, "log", "--format=%s")).toBe("first");
    expect(await kinds(repo)).toEqual({});
  });

  it("rejects an empty message, nothing staged, and a failing hook", async () => {
    const repo = makeRepo();
    await expect(commitChanges(repo, { message: "  ", stageAll: false })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(commitChanges(repo, { message: "x", stageAll: true })).rejects.toMatchObject({
      code: "rejected",
      message: expect.stringContaining("nothing staged"),
    });
    writeFileSync(join(repo, "a.txt"), "changed\n");
    const hook = join(repo, ".git", "hooks", "pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho blocked by hook >&2\nexit 1\n", { mode: 0o755 });
    await expect(commitChanges(repo, { message: "x", stageAll: true })).rejects.toMatchObject({
      code: "rejected",
      message: expect.stringContaining("blocked by hook"),
    });
  });
});

describe("fileDiff", () => {
  it("shows staged, unstaged and untracked changes of one file", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "a.txt"), "staged\n");
    await setStaged(repo, ["a.txt"], true);
    writeFileSync(join(repo, "a.txt"), "unstaged\n");
    writeFileSync(join(repo, "new.txt"), "brand new\n");
    const staged = await fileDiff(repo, { path: "a.txt", kind: "staged" });
    expect(staged.patch).toContain("+staged");
    expect(staged.patch).not.toContain("unstaged");
    const unstaged = await fileDiff(repo, { path: "a.txt", kind: "unstaged" });
    expect(unstaged.patch).toContain("-staged");
    expect(unstaged.patch).toContain("+unstaged");
    const untracked = await fileDiff(repo, { path: "new.txt", kind: "untracked" });
    expect(untracked.patch).toContain("+brand new");
    expect(untracked.patch).toMatch(/^diff --git a\/new\.txt b\/new\.txt/);
  });

  it("lists the files of an untracked directory and refuses ignored files", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, ".gitignore"), "secret.env\n");
    mkdirSync(join(repo, "dir"));
    writeFileSync(join(repo, "dir", "one.txt"), "1\n");
    writeFileSync(join(repo, "dir", "two.txt"), "2\n");
    writeFileSync(join(repo, "secret.env"), "TOKEN=1\n");
    const dir = await fileDiff(repo, { path: "dir/", kind: "untracked" });
    expect(dir.patch).toContain("+1");
    expect(dir.patch).toContain("+2");
    expect((await fileDiff(repo, { path: "secret.env", kind: "untracked" })).patch).toBe("");
  });

  it("shows the old and new path of a staged rename", async () => {
    const repo = makeRepo();
    sh(repo, "mv", "a.txt", "renamed.txt");
    const diff = await fileDiff(repo, { path: "renamed.txt", origPath: "a.txt", kind: "staged" });
    expect(diff.patch).toContain("renamed.txt");
    expect(diff.patch).toContain("a.txt");
  });
});
