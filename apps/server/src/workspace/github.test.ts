import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import {
  createPullRequest,
  defaultBaseBranch,
  getPullRequestState,
  parsePullRequest,
  summarizeChecks,
} from "./github.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trimEnd();

/** 假的 gh:把收到的参数写进 args.log,按脚本内容回应。 */
function fakeGh(script: string) {
  const dir = tempDir("ade-gh-bin-");
  const log = join(dir, "args.log");
  const path = join(dir, "gh");
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n${script}\n`);
  chmodSync(path, 0o755);
  return { env: { PATH: `${dir}${delimiter}${process.env["PATH"]}` }, log };
}

function repoWithRemote() {
  const remote = tempDir("ade-gh-remote-");
  sh(remote, "init", "-q", "--bare", "-b", "main");
  const repo = tempDir("ade-gh-repo-");
  sh(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "one\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  sh(repo, "remote", "add", "origin", remote);
  sh(repo, "push", "-q", "-u", "origin", "main");
  return repo;
}

describe("pull request parsing", () => {
  it("summarises checks from check runs and status contexts", () => {
    expect(summarizeChecks([])).toBeNull();
    expect(
      summarizeChecks([
        { conclusion: "SUCCESS" },
        { conclusion: "SKIPPED" },
        { conclusion: "FAILURE" },
        { status: "IN_PROGRESS", conclusion: "" },
        { state: "PENDING" },
        { state: "SUCCESS" },
      ]),
    ).toEqual({ passing: 3, failing: 1, pending: 2 });
  });

  it("parses gh's json and rejects garbage", () => {
    expect(
      parsePullRequest(
        JSON.stringify({
          number: 7,
          url: "https://github.com/a/b/pull/7",
          title: "T",
          state: "MERGED",
          isDraft: false,
          baseRefName: "main",
          statusCheckRollup: [],
        }),
      ),
    ).toEqual({
      number: 7,
      url: "https://github.com/a/b/pull/7",
      title: "T",
      state: "MERGED",
      isDraft: false,
      base: "main",
      checks: null,
    });
    expect(parsePullRequest("nope")).toBeNull();
  });
});

describe("getPullRequestState", () => {
  it("reports gh as missing when it is not installed", async () => {
    const repo = repoWithRemote();
    const state = await getPullRequestState(repo, { env: { PATH: "/nonexistent" } });
    expect(state).toMatchObject({ gh: "missing", pr: null, defaultBase: "main" });
  });

  it("maps gh's answers: a PR, no PR, not logged in, not a GitHub remote", async () => {
    const repo = repoWithRemote();
    const found = fakeGh(
      `echo '{"number":3,"url":"https://github.com/o/r/pull/3","title":"Hi","state":"OPEN","isDraft":true,"baseRefName":"main","statusCheckRollup":[{"conclusion":"SUCCESS"}]}'`,
    );
    expect(await getPullRequestState(repo, found)).toMatchObject({
      gh: "ready",
      pr: { number: 3, isDraft: true, checks: { passing: 1, failing: 0, pending: 0 } },
    });
    const none = fakeGh(`echo 'no pull requests found for branch "x"' >&2; exit 1`);
    expect(await getPullRequestState(repo, none)).toMatchObject({ gh: "ready", pr: null });
    const loggedOut = fakeGh(
      `echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4`,
    );
    expect((await getPullRequestState(repo, loggedOut)).gh).toBe("unauthenticated");
    const other = fakeGh(
      `echo 'none of the git remotes configured for this repository point to a known GitHub host' >&2; exit 1`,
    );
    expect((await getPullRequestState(repo, other)).gh).toBe("unsupported");
    const broken = fakeGh(`echo 'boom' >&2; exit 1`);
    await expect(getPullRequestState(repo, broken)).rejects.toMatchObject({ code: "rejected" });
  });
});

describe("createPullRequest", () => {
  it("pushes the branch first, then asks gh to open the PR with plain arguments", async () => {
    const repo = repoWithRemote();
    sh(repo, "checkout", "-q", "-b", "feature");
    writeFileSync(join(repo, "b.txt"), "b\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "add b");
    const fake = fakeGh(`echo 'https://github.com/o/r/pull/9'`);
    const result = await createPullRequest(
      repo,
      { title: "Add b; $(rm -rf /)", body: "line1\nline2", base: "main", draft: true },
      fake,
    );
    expect(result).toEqual({ url: "https://github.com/o/r/pull/9" });
    expect(sh(repo, "rev-parse", "--abbrev-ref", "@{u}")).toBe("origin/feature");
    const logged = execFileSync("cat", [fake.log], { encoding: "utf8" });
    expect(logged).toContain("pr create --title Add b; $(rm -rf /) --body line1");
    expect(logged).toContain("--base main --draft");
  });

  it("validates the input and surfaces gh's failure", async () => {
    const repo = repoWithRemote();
    const fake = fakeGh(`echo 'a pull request already exists' >&2; exit 1`);
    await expect(
      createPullRequest(repo, { title: " ", body: "", draft: false }, fake),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      createPullRequest(repo, { title: "x", body: "", base: "--evil", draft: false }, fake),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      createPullRequest(repo, { title: "x", body: "", draft: false }, fake),
    ).rejects.toMatchObject({ message: expect.stringContaining("already exists") });
  });
});

describe("defaultBaseBranch", () => {
  it("is null without a remote", async () => {
    const repo = tempDir("ade-gh-norepo-");
    sh(repo, "init", "-q", "-b", "main");
    expect(await defaultBaseBranch(repo)).toBeNull();
  });
});
