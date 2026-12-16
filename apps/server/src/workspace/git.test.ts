import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { git, gitOk, GitError, isGitRepo, refExists } from "./git.ts";

describe("git", () => {
  it("runs git in C locale and reports the exit code", async () => {
    const dir = tempDir("ade-git-");
    expect(await isGitRepo(dir)).toBe(false);
    await gitOk(["init", "-q", "-b", "main"], dir);
    expect(await isGitRepo(dir)).toBe(true);
    expect(await refExists(dir, "HEAD")).toBe(false);
    const result = await git(["rev-parse", "--verify", "nope"], dir);
    expect(result.code).not.toBe(0);
    expect(result.timedOut).toBe(false);
  });

  it("throws GitError with stderr when a command fails", async () => {
    const dir = tempDir("ade-git-");
    const error = await gitOk(["rev-parse", "HEAD"], dir).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).args).toEqual(["rev-parse", "HEAD"]);
    expect((error as GitError).stderr).toMatch(/not a git repository/i);
  });

  it("truncates stdout at the limit", async () => {
    const dir = tempDir("ade-git-");
    await gitOk(["init", "-q"], dir);
    const result = await git(["config", "--list", "--show-origin"], dir, { limit: 10 });
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(10);
  });

  it("kills a command that runs too long", async () => {
    const dir = tempDir("ade-git-");
    await gitOk(["init", "-q"], dir);
    const result = await git(["-c", "alias.slow=!sleep 5", "slow"], dir, { timeoutMs: 100 });
    expect(result.timedOut).toBe(true);
    expect(result.code).not.toBe(0);
  });
});
