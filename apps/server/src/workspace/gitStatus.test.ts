import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { getGitStatus, parseStatus } from "./gitStatus.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

function makeRepo() {
  const dir = tempDir("ade-gs-repo-");
  sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, "b.txt"), "two\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

const byPath = (status: Awaited<ReturnType<typeof getGitStatus>>, path: string) =>
  status.files.find((file) => file.path === path);

describe("getGitStatus", () => {
  it("is clean on a fresh commit", async () => {
    const status = await getGitStatus(makeRepo());
    expect(status).toMatchObject({
      branch: "main",
      detached: false,
      upstream: null,
      ahead: null,
      behind: null,
      baseAhead: null,
      files: [],
      counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
      operation: null,
      truncated: false,
    });
    expect(status.head).toMatch(/^[0-9a-f]{7}$/);
  });

  it("reports staged, unstaged, untracked, deleted and renamed files", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "a.txt"), "changed\n");
    writeFileSync(join(repo, "new.txt"), "n\n");
    sh(repo, "add", "new.txt");
    writeFileSync(join(repo, "new.txt"), "n2\n");
    writeFileSync(join(repo, "loose file.txt"), "x\n");
    rmSync(join(repo, "b.txt"));
    const status = await getGitStatus(repo);
    expect(byPath(status, "a.txt")).toMatchObject({ staged: null, unstaged: "modified" });
    expect(byPath(status, "new.txt")).toMatchObject({ staged: "added", unstaged: "modified" });
    expect(byPath(status, "loose file.txt")).toMatchObject({ staged: null, unstaged: "untracked" });
    expect(byPath(status, "b.txt")).toMatchObject({ staged: null, unstaged: "deleted" });
    expect(status.counts).toEqual({ staged: 1, unstaged: 3, untracked: 1, conflicted: 0 });
  });

  it("reports renames with the original path", async () => {
    const repo = makeRepo();
    renameSync(join(repo, "a.txt"), join(repo, "renamed.txt"));
    sh(repo, "add", "-A");
    expect(byPath(await getGitStatus(repo), "renamed.txt")).toMatchObject({
      staged: "renamed",
      origPath: "a.txt",
    });
  });

  it("handles detached HEAD and a repository without commits", async () => {
    const repo = makeRepo();
    sh(repo, "checkout", "-q", "--detach");
    expect(await getGitStatus(repo)).toMatchObject({ branch: null, detached: true });

    const empty = tempDir("ade-gs-empty-");
    sh(empty, "init", "-q", "-b", "main");
    writeFileSync(join(empty, "x.txt"), "x\n");
    const status = await getGitStatus(empty);
    expect(status).toMatchObject({ branch: "main", detached: false, head: null });
    expect(byPath(status, "x.txt")).toMatchObject({ unstaged: "untracked" });
  });

  it("reports ahead and behind of the upstream", async () => {
    const remote = tempDir("ade-gs-remote-");
    sh(remote, "init", "-q", "--bare", "-b", "main");
    const repo = makeRepo();
    sh(repo, "remote", "add", "origin", remote);
    sh(repo, "push", "-q", "-u", "origin", "main");
    writeFileSync(join(repo, "c.txt"), "c\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "local");
    const other = tempDir("ade-gs-other-");
    sh(other, "clone", "-q", remote, ".");
    writeFileSync(join(other, "d.txt"), "d\n");
    sh(other, "add", "-A");
    sh(other, "commit", "-q", "-m", "remote");
    sh(other, "push", "-q");
    sh(repo, "fetch", "-q");
    expect(await getGitStatus(repo)).toMatchObject({
      upstream: "origin/main",
      ahead: 1,
      behind: 1,
    });
  });

  it("scopes files to a subdirectory and strips the prefix", async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, "pkg"));
    writeFileSync(join(repo, "pkg", "kept.txt"), "k\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "pkg");
    writeFileSync(join(repo, "pkg", "in.txt"), "in\n");
    writeFileSync(join(repo, "out.txt"), "out\n");
    const status = await getGitStatus(join(repo, "pkg"));
    expect(status.files.map((file) => file.path)).toEqual(["in.txt"]);
    expect(status.counts.untracked).toBe(1);
  });

  it("counts commits ahead of the base", async () => {
    const repo = makeRepo();
    const base = sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "c.txt"), "c\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "next");
    expect((await getGitStatus(repo, { base })).baseAhead).toBe(1);
    expect((await getGitStatus(repo)).baseAhead).toBeNull();
  });

  it("detects conflicts and the merge in progress", async () => {
    const repo = makeRepo();
    sh(repo, "checkout", "-q", "-b", "feature");
    writeFileSync(join(repo, "a.txt"), "feature\n");
    sh(repo, "commit", "-q", "-am", "feature");
    sh(repo, "checkout", "-q", "main");
    writeFileSync(join(repo, "a.txt"), "main\n");
    sh(repo, "commit", "-q", "-am", "main");
    expect(() => sh(repo, "merge", "feature")).toThrow();
    const status = await getGitStatus(repo);
    expect(status.operation).toBe("merge");
    expect(status.counts.conflicted).toBe(1);
    expect(byPath(status, "a.txt")).toMatchObject({ unstaged: "conflicted" });
  });

  it("caps the file list but keeps exact counts", () => {
    const output =
      Array.from({ length: 2005 }, (_, index) => `? dir/f${index}.txt`).join("\0") + "\0";
    const parsed = parseStatus(output, "");
    expect(parsed.files).toHaveLength(2000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.counts.untracked).toBe(2005);
  });
});
