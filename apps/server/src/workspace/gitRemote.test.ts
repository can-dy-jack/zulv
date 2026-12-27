import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { pickRemote } from "./git.ts";
import { batchSshEnv, explainRemoteFailure, syncRemote } from "./gitRemote.ts";
import { getGitStatus } from "./gitStatus.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

function setup() {
  const remote = tempDir("ade-sync-remote-");
  sh(remote, "init", "-q", "--bare", "-b", "main");
  const repo = tempDir("ade-sync-repo-");
  sh(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "one\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  sh(repo, "remote", "add", "origin", remote);
  return { remote, repo };
}

function clone(remote: string) {
  const dir = tempDir("ade-sync-clone-");
  sh(dir, "clone", "-q", remote, ".");
  return dir;
}

const commit = (dir: string, file: string, text: string) => {
  writeFileSync(join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", `add ${file}`);
};

describe("pickRemote", () => {
  it("prefers the upstream's remote, then origin, then the only remote", () => {
    expect(pickRemote(["origin", "fork"], "fork/main")).toBe("fork");
    expect(pickRemote(["a", "a/b"], "a/b/main")).toBe("a/b");
    expect(pickRemote(["origin", "fork"], null)).toBe("origin");
    expect(pickRemote(["fork"], null)).toBe("fork");
    expect(pickRemote(["x", "y"], null)).toBeNull();
    expect(pickRemote([], null)).toBeNull();
  });
});

describe("batchSshEnv", () => {
  it("adds BatchMode to the default ssh only", async () => {
    const { repo } = setup();
    // 测试机自己的 ~/.gitconfig 可能配了 core.sshCommand:读配置时用一个空的全局配置
    const previous = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = join(tempDir("ade-ssh-home-"), "gitconfig");
    try {
      const clean: NodeJS.ProcessEnv = { ...process.env };
      delete clean.GIT_SSH;
      delete clean.GIT_SSH_COMMAND;
      expect(await batchSshEnv(repo, clean)).toEqual({ GIT_SSH_COMMAND: "ssh -o BatchMode=yes" });
      // 用户指定了怎么连 ssh(Windows 上的系统 OpenSSH、PuTTY 的 plink):不盖掉
      expect(await batchSshEnv(repo, { ...clean, GIT_SSH: "C:\\PuTTY\\plink.exe" })).toEqual({});
      expect(await batchSshEnv(repo, { ...clean, GIT_SSH_COMMAND: "ssh -i key" })).toEqual({});
      sh(repo, "config", "core.sshCommand", "C:/Windows/System32/OpenSSH/ssh.exe");
      expect(await batchSshEnv(repo, clean)).toEqual({});
    } finally {
      if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = previous;
    }
  });
});

describe("syncRemote", () => {
  it("publishes a branch without upstream, then pushes later commits", async () => {
    const { remote, repo } = setup();
    await syncRemote(repo, "push");
    expect(sh(repo, "rev-parse", "--abbrev-ref", "@{u}")).toBe("origin/main");
    expect(sh(remote, "rev-parse", "main")).toBe(sh(repo, "rev-parse", "HEAD"));
    commit(repo, "b.txt", "b\n");
    expect((await getGitStatus(repo)).ahead).toBe(1);
    await syncRemote(repo, "push");
    expect(sh(remote, "rev-parse", "main")).toBe(sh(repo, "rev-parse", "HEAD"));
  });

  it("fetches and fast-forwards, but never merges a diverged branch", async () => {
    const { remote, repo } = setup();
    await syncRemote(repo, "push");
    const other = clone(remote);
    commit(other, "c.txt", "c\n");
    sh(other, "push", "-q");

    await syncRemote(repo, "fetch");
    expect(await getGitStatus(repo)).toMatchObject({ ahead: 0, behind: 1 });
    await syncRemote(repo, "pull");
    expect(await getGitStatus(repo)).toMatchObject({ ahead: 0, behind: 0 });

    commit(other, "d.txt", "d\n");
    sh(other, "push", "-q");
    commit(repo, "e.txt", "e\n");
    await syncRemote(repo, "fetch");
    await expect(syncRemote(repo, "pull")).rejects.toMatchObject({
      code: "rejected",
      message: expect.stringContaining("diverged"),
    });
    await expect(syncRemote(repo, "push")).rejects.toMatchObject({
      code: "rejected",
      message: expect.stringContaining("Pull first"),
    });
  });

  it("rejects when there is no remote, no upstream to pull from, or a detached HEAD", async () => {
    const lonely = tempDir("ade-sync-lonely-");
    sh(lonely, "init", "-q", "-b", "main");
    commit(lonely, "a.txt", "a\n");
    await expect(syncRemote(lonely, "push")).rejects.toMatchObject({ code: "rejected" });

    const { repo } = setup();
    await expect(syncRemote(repo, "pull")).rejects.toMatchObject({
      message: expect.stringContaining("no upstream"),
    });
    sh(repo, "checkout", "-q", "--detach");
    await expect(syncRemote(repo, "push")).rejects.toMatchObject({
      message: expect.stringContaining("detached"),
    });
  });
});

describe("explainRemoteFailure", () => {
  const result = (stderr: string) => ({
    code: 1,
    stdout: "",
    stderr,
    truncated: false,
    timedOut: false,
  });
  it("recognises authentication problems", () => {
    expect(
      explainRemoteFailure(result("fatal: Authentication failed for 'https://x'"), "push"),
    ).toContain("authenticate");
    expect(
      explainRemoteFailure(result("git@x: Permission denied (publickey)."), "fetch"),
    ).toContain("authenticate");
  });
});
