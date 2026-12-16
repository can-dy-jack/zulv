import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { gitBlame, gitLog, gitShow } from "./gitHistory.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=Ann", "-c", "user.email=a@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

function repo() {
  const dir = tempDir("ade-history-");
  sh(dir, "init", "-q", "-b", "main");
  for (const n of [1, 2, 3]) {
    writeFileSync(join(dir, "a.txt"), `${"line\n".repeat(n)}`);
    writeFileSync(join(dir, `f${n}.txt`), `${n}\n`);
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", `commit ${n}`);
  }
  sh(dir, "tag", "v1");
  return dir;
}

describe("gitLog", () => {
  it("pages newest first, with refs, and can be limited to a file", async () => {
    const dir = repo();
    const page = await gitLog(dir, { limit: 2, skip: 0 });
    expect(page.commits.map((c) => c.subject)).toEqual(["commit 3", "commit 2"]);
    expect(page.hasMore).toBe(true);
    expect(page.commits[0]).toMatchObject({ author: "Ann" });
    expect(page.commits[0]!.refs).toEqual(expect.arrayContaining(["main", "tag: v1"]));
    expect(page.commits[0]!.sha).toHaveLength(40);
    const rest = await gitLog(dir, { limit: 2, skip: 2 });
    expect(rest.commits.map((c) => c.subject)).toEqual(["commit 1"]);
    expect(rest.hasMore).toBe(false);
    const forFile = await gitLog(dir, { limit: 10, skip: 0, path: "f2.txt" });
    expect(forFile.commits.map((c) => c.subject)).toEqual(["commit 2"]);
  });

  it("is empty for a repository without commits", async () => {
    const dir = tempDir("ade-history-empty-");
    sh(dir, "init", "-q", "-b", "main");
    expect(await gitLog(dir, { limit: 10, skip: 0 })).toEqual({ commits: [], hasMore: false });
  });
});

describe("gitShow", () => {
  it("returns the message and the patch, and rejects bad input", async () => {
    const dir = repo();
    const [latest] = (await gitLog(dir, { limit: 1, skip: 0 })).commits;
    const detail = await gitShow(dir, latest!.sha);
    expect(detail.message).toBe("commit 3");
    expect(detail.patch).toContain("diff --git a/f3.txt b/f3.txt");
    expect(detail.truncated).toBe(false);
    await expect(gitShow(dir, "--evil")).rejects.toMatchObject({ code: "invalid" });
    await expect(gitShow(dir, "deadbeef")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("gitBlame", () => {
  it("attributes every line and marks uncommitted ones", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "line\nline\nline\nnew line\n");
    const blame = await gitBlame(dir, "a.txt");
    expect(blame.lines).toHaveLength(4);
    const shas = [...new Set(blame.lines)];
    expect(shas.length).toBeGreaterThanOrEqual(2);
    const uncommitted = blame.lines[3]!;
    expect(uncommitted).toMatch(/^0+$/);
    expect(blame.commits[blame.lines[0]!]).toMatchObject({ author: "Ann", summary: "commit 1" });
    await expect(gitBlame(dir, "missing.txt")).rejects.toMatchObject({ code: "rejected" });
    await expect(gitBlame(dir, "../x")).rejects.toMatchObject({ code: "invalid" });
  });
});
