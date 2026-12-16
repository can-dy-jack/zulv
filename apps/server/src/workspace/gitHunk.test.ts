import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { fileDiff } from "./gitOps.ts";
import { applyHunk, singleHunkPatch, splitFilePatch } from "./gitHunk.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`).join("\n") + "\n";

/** 30 行的文件,改第 2 行和第 28 行:两个互不相连的 hunk。 */
function twoHunks() {
  const dir = tempDir("ade-hunk-");
  sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "f.txt"), lines(1, 30));
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  const edited = lines(1, 30).replace("line 2\n", "two\n").replace("line 28\n", "twenty-eight\n");
  writeFileSync(join(dir, "f.txt"), edited);
  return dir;
}

const hunkHeaders = async (dir: string, kind: "staged" | "unstaged") =>
  splitFilePatch((await fileDiff(dir, { path: "f.txt", kind })).patch).hunks.map((h) => h[0]!);

describe("splitFilePatch", () => {
  it("separates the file header from the hunks", async () => {
    const dir = twoHunks();
    const { header, hunks } = splitFilePatch(
      (await fileDiff(dir, { path: "f.txt", kind: "unstaged" })).patch,
    );
    expect(header[0]).toMatch(/^diff --git/);
    expect(hunks).toHaveLength(2);
    expect(() => singleHunkPatch("diff --git a/x b/x\n", 0, "@@ -1 +1 @@")).toThrow();
  });
});

describe("applyHunk", () => {
  it("stages one hunk, unstages it again and discards the other", async () => {
    const dir = twoHunks();
    const [first, second] = await hunkHeaders(dir, "unstaged");
    const ref = "refs/ade/checkpoints/t/discard-h";

    await applyHunk(dir, {
      path: "f.txt",
      kind: "unstaged",
      action: "stage",
      hunkIndex: 0,
      hunk: first!,
      recoverRef: ref,
    });
    expect(sh(dir, "diff", "--cached")).toContain("+two");
    expect(sh(dir, "diff", "--cached")).not.toContain("twenty-eight");
    expect(sh(dir, "diff")).toContain("+twenty-eight");

    const [staged] = await hunkHeaders(dir, "staged");
    await applyHunk(dir, {
      path: "f.txt",
      kind: "staged",
      action: "unstage",
      hunkIndex: 0,
      hunk: staged!,
      recoverRef: ref,
    });
    expect(sh(dir, "diff", "--cached")).toBe("");

    const [again, last] = await hunkHeaders(dir, "unstaged");
    expect(again).toBe(first);
    await applyHunk(dir, {
      path: "f.txt",
      kind: "unstaged",
      action: "discard",
      hunkIndex: 1,
      hunk: last!,
      recoverRef: ref,
    });
    const content = readFileSync(join(dir, "f.txt"), "utf8");
    expect(content).toContain("two");
    expect(content).toContain("line 28");
    expect(content).not.toContain("twenty-eight");
    expect(sh(dir, "show", `${ref}:f.txt`)).toContain("twenty-eight");
    expect(second).toBe(last);
  });

  it("rejects a stale hunk, a mismatched action and an untracked file", async () => {
    const dir = twoHunks();
    const [first] = await hunkHeaders(dir, "unstaged");
    const ref = "refs/ade/checkpoints/t/discard-x";
    await expect(
      applyHunk(dir, {
        path: "f.txt",
        kind: "unstaged",
        action: "stage",
        hunkIndex: 0,
        hunk: "@@ -9,9 +9,9 @@",
        recoverRef: ref,
      }),
    ).rejects.toMatchObject({ code: "rejected", message: expect.stringContaining("changed") });
    await expect(
      applyHunk(dir, {
        path: "f.txt",
        kind: "staged",
        action: "stage",
        hunkIndex: 0,
        hunk: first!,
        recoverRef: ref,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    writeFileSync(join(dir, "new.txt"), "x\n");
    await expect(
      applyHunk(dir, {
        path: "new.txt",
        kind: "unstaged",
        action: "stage",
        hunkIndex: 0,
        hunk: "@@ -0,0 +1 @@",
        recoverRef: ref,
      }),
    ).rejects.toMatchObject({ code: "rejected" });
    await expect(
      applyHunk(dir, {
        path: "../x",
        kind: "unstaged",
        action: "stage",
        hunkIndex: 0,
        hunk: first!,
        recoverRef: ref,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });
});
