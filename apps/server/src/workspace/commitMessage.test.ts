import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { buildCommitPrompt, collectCommitContext, sanitizeCommitMessage } from "./commitMessage.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  }).trimEnd();

describe("sanitizeCommitMessage", () => {
  it("strips fences, prefixes and quotes around the subject", () => {
    expect(sanitizeCommitMessage("```\nFix the bug\n\nbody\n```")).toBe("Fix the bug\n\nbody");
    expect(sanitizeCommitMessage('Commit message: "Fix the bug"')).toBe("Fix the bug");
    expect(sanitizeCommitMessage("  Add x\n\n\n\nwhy  \n")).toBe("Add x\n\nwhy");
  });

  it("caps very long replies", () => {
    expect(sanitizeCommitMessage("x".repeat(9000)).length).toBeLessThanOrEqual(4001);
  });
});

describe("collectCommitContext", () => {
  function repo() {
    const dir = tempDir("ade-cm-");
    sh(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "one\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "feat: first");
    return dir;
  }

  it("is null when there is nothing to describe", async () => {
    expect(await collectCommitContext(repo())).toBeNull();
  });

  it("prefers the staged changes over everything else", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "two\n");
    writeFileSync(join(dir, "b.txt"), "b\n");
    sh(dir, "add", "a.txt");
    const context = (await collectCommitContext(dir))!;
    expect(context.source).toBe("staged");
    expect(context.diff).toContain("+two");
    expect(context.untracked).toEqual([]);
    expect(context.recent).toEqual(["feat: first"]);
  });

  it("falls back to all changes plus untracked file names", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "two\n");
    writeFileSync(join(dir, "b.txt"), "b\n");
    const context = (await collectCommitContext(dir))!;
    expect(context.source).toBe("all");
    expect(context.diff).toContain("+two");
    expect(context.untracked).toEqual(["b.txt"]);
    const prompt = buildCommitPrompt(context);
    expect(prompt).toContain("feat: first");
    expect(prompt).toContain("b.txt");
  });
});
