import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  captureRef,
  copyCheckpointRefs,
  parseNumstat,
  pruneCheckpointRefs,
  restoreWorkspace,
} from "../src/workspace/checkpoint.ts";
import { planRestore } from "../src/workspace/checkpointRestore.ts";
import { startCore, type Core } from "../src/core.ts";
import {
  count,
  createThread,
  fakeAgentAdapter,
  messageCommand,
  tempDir,
  waitForProjection,
  ended,
  singleAgent,
} from "./helpers.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();

function makeRepo() {
  const dir = tempDir("ade-git-");
  sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "*.log\n");
  writeFileSync(join(dir, "existing.txt"), "one\n");
  writeFileSync(join(dir, "delete-me.txt"), "bye\nbye\n");
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  return dir;
}

let core: Core | undefined;
afterEach(async () => {
  await core?.close();
  core = undefined;
});

const start = (options: Partial<Parameters<typeof startCore>[0]> = {}) =>
  (core = startCore({ dbPath: ":memory:", agents: singleAgent(fakeAgentAdapter()), ...options }));

describe("checkpoints", () => {
  it("summarizes exactly the files the agent changed, without touching the repo state", async () => {
    const repo = makeRepo();
    const logBefore = sh(repo, "log", "--oneline");
    const branchesBefore = sh(repo, "branch", "--list");
    const c = start();
    const { threadId } = createThread(c, repo);
    const command = messageCommand(threadId, "please edit");
    c.sink.dispatch(command);

    const projection = await waitForProjection(c, threadId, (p) => p.checkpoints.length > 0);

    const [checkpoint] = projection.checkpoints;
    expect(checkpoint!.runId).toBe(command.runId);
    expect([...checkpoint!.files].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: "created.txt", additions: 1, deletions: 0 },
      { path: "delete-me.txt", additions: 0, deletions: 2 },
      { path: "existing.txt", additions: 1, deletions: 0 },
    ]);
    expect(sh(repo, "status", "--short").split("\n").sort()).toEqual([
      " D delete-me.txt",
      " M existing.txt",
      "?? created.txt",
    ]);
    expect(sh(repo, "log", "--oneline")).toBe(logBefore);
    expect(sh(repo, "branch", "--list")).toBe(branchesBefore);
    expect(
      sh(repo, "for-each-ref", "refs/ade", "--format=%(refname:short)").split("\n").sort(),
    ).toEqual([`ade/checkpoints/${threadId}/1-baseline`, `ade/checkpoints/${threadId}/1-final`]);
    expect(readdirSync(join(repo, ".git")).filter((f) => f.startsWith("ade-index"))).toEqual([]);
  });

  it("does not wait for the checkpoint before completing the run, and serves the diff on demand", async () => {
    const repo = makeRepo();
    const c = start();
    const { threadId } = createThread(c, repo);
    const command = messageCommand(threadId, "please edit");
    c.sink.dispatch(command);
    await waitForProjection(c, threadId, (p) => p.checkpoints.length > 0);

    const diff = await c.checkpoints.getTurnDiff({ threadId, runId: command.runId });

    expect(diff.truncated).toBe(false);
    expect(diff.patch).toContain("+changed");
    expect(diff.patch).toContain("created.txt");
    expect(diff.patch).toContain("deleted file mode");
    expect(diff.patch).not.toContain("ignored.log");
  });

  it("serves the files of a diff and one file at a time, for reading what a truncation cut off", async () => {
    const repo = makeRepo();
    const c = start();
    const { threadId } = createThread(c, repo);
    const command = messageCommand(threadId, "please edit");
    c.sink.dispatch(command);
    await waitForProjection(c, threadId, (p) => p.checkpoints.length > 0);

    const files = await c.checkpoints.listDiffFiles({ threadId, runId: command.runId });
    expect(files?.map((file) => file.path).sort()).toEqual([
      "created.txt",
      "delete-me.txt",
      "existing.txt",
    ]);
    const one = await c.checkpoints.getTurnDiff({
      threadId,
      runId: command.runId,
      path: "created.txt",
    });
    expect(one.patch).toContain("created.txt");
    expect(one.patch).not.toContain("existing.txt");
    // 文件名里的通配符按字面意思,不会匹配到别的文件
    const none = await c.checkpoints.getTurnDiff({ threadId, runId: command.runId, path: "*.txt" });
    expect(none.patch).toBe("");
    expect(await c.checkpoints.listDiffFiles({ threadId, runId: "nope" })).toBeNull();
  });

  it("truncates oversized diffs", async () => {
    const repo = makeRepo();
    const c = start({ diffLimitBytes: 64 });
    const { threadId } = createThread(c, repo);
    const command = messageCommand(threadId, "please edit");
    c.sink.dispatch(command);
    await waitForProjection(c, threadId, (p) => p.checkpoints.length > 0);

    const diff = await c.checkpoints.getTurnDiff({ threadId, runId: command.runId });

    expect(diff.truncated).toBe(true);
    expect(diff.patch.length).toBeLessThanOrEqual(64);
  });

  it("ignores files listed in .gitignore", async () => {
    const repo = makeRepo();
    const c = start();
    const { threadId } = createThread(c, repo);
    c.sink.dispatch(messageCommand(threadId, "please edit"));
    const projection = await waitForProjection(c, threadId, (p) => p.checkpoints.length > 0);
    expect(projection.checkpoints[0]!.files.some((f) => f.path === "ignored.log")).toBe(false);
    expect(existsSync(join(repo, "ignored.log"))).toBe(true);
  });

  it("skips non-git projects entirely", async () => {
    const dir = tempDir("ade-plain-");
    const c = start();
    const { threadId } = createThread(c, dir);
    c.sink.dispatch(messageCommand(threadId, "please edit"));

    const projection = await waitForProjection(c, threadId, ended);
    await c.worker.stop();

    expect(projection.checkpoints).toEqual([]);
    expect(count(c.db, "effect_outbox")).toBe(1);
    expect(c.db.prepare("SELECT effect_type FROM effect_outbox").get()).toMatchObject({
      effect_type: "provider-turn.start",
    });
  });

  it("works in a repository with no commits yet", async () => {
    const dir = tempDir("ade-empty-git-");
    sh(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, ".gitignore"), "*.log\n");
    writeFileSync(join(dir, "existing.txt"), "one\n");
    const c = start();
    const { threadId } = createThread(c, dir);
    c.sink.dispatch(messageCommand(threadId, "please edit"));

    const projection = await waitForProjection(c, threadId, (p) => p.checkpoints.length > 0);

    expect(projection.checkpoints[0]!.files.map((f) => f.path).sort()).toEqual([
      "created.txt",
      "existing.txt",
    ]);
  });
});

describe("parseNumstat", () => {
  it("parses -z output, binary files and paths with tabs", () => {
    expect(parseNumstat("3\t1\ta.txt\0-\t-\timg.png\0")).toEqual([
      { path: "a.txt", additions: 3, deletions: 1 },
      { path: "img.png", additions: 0, deletions: 0 },
    ]);
    expect(parseNumstat("")).toEqual([]);
  });
});

describe("restoring the workspace from a checkpoint", () => {
  it("writes back changed and deleted files, removes new ones, inside the cwd only", async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, "pkg"));
    writeFileSync(join(repo, "pkg", "a.txt"), "a\n");
    sh(repo, "add", "-A");
    sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "pkg");
    const cwd = join(repo, "pkg");
    await captureRef(cwd, "refs/ade/test/target");

    writeFileSync(join(cwd, "a.txt"), "changed\n");
    writeFileSync(join(cwd, "new.txt"), "new\n");
    writeFileSync(join(cwd, "keep.log"), "ignored\n");
    writeFileSync(join(repo, "existing.txt"), "outside\n");
    sh(repo, "add", "existing.txt");

    expect((await restoreWorkspace(cwd, "refs/ade/test/target")).sort()).toEqual([
      "a.txt",
      "new.txt",
    ]);
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("a\n");
    expect(existsSync(join(cwd, "new.txt"))).toBe(false);
    expect(existsSync(join(cwd, "keep.log"))).toBe(true);
    // cwd 之外的文件和用户的暂存区都不动
    expect(sh(repo, "status", "--short")).toBe("M  existing.txt");

    rmSync(join(cwd, "a.txt"));
    await restoreWorkspace(cwd, "refs/ade/test/target");
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("a\n");
  });

  it("skips files another conversation changed during an overlapping turn, or changed between turns", async () => {
    const repo = makeRepo();
    const write = (name: string, text: string) => writeFileSync(join(repo, name), text);
    const capture = async (name: string, at: number) => {
      await captureRef(repo, `refs/ade/test/${name}`);
      return { sha: sh(repo, "rev-parse", `refs/ade/test/${name}`), at };
    };

    // 本对话两轮:第 1 轮改 a、shared,第 2 轮又改 a;两轮之间别处改过 a
    const base1 = await capture("base1", 100);
    write("a.txt", "1\n");
    write("shared.txt", "1\n");
    write("b.txt", "1\n");
    const otherBase = await capture("other-base", 150);
    write("shared.txt", "other\n");
    const otherFinal = await capture("other-final", 160);
    const final1 = await capture("final1", 200);
    write("a.txt", "outside\n");
    const base2 = await capture("base2", 300);
    write("a.txt", "2\n");
    const final2 = await capture("final2", 400);
    const current = await capture("current", 500);

    const turns = [
      { ordinal: 1, baseline: base1, final: final1 },
      { ordinal: 2, baseline: base2, final: final2 },
    ];
    const plan = await planRestore(repo, {
      current: current.sha,
      turns,
      // 复制过去的检查点(同一对提交)不算另一个对话的改动
      others: [{ ordinal: 1, baseline: otherBase, final: otherFinal }, ...turns],
    });
    expect(plan.restore).toEqual([{ path: "b.txt", source: base1.sha, remove: true }]);
    expect(plan.skipped).toEqual([
      { path: "a.txt", reason: "changed" },
      { path: "shared.txt", reason: "parallel" },
    ]);

    const inherited = await planRestore(repo, {
      current: current.sha,
      turns,
      others: [],
      inheritedBefore: 250,
    });
    expect(inherited.skipped.map((file) => file.reason)).toEqual([
      "inherited",
      "inherited",
      "inherited",
    ]);
  });

  it("copies and prunes checkpoint refs by turn number", async () => {
    const repo = makeRepo();
    for (const ref of ["1-baseline", "1-final", "2-baseline", "2-final", "10-final"])
      await captureRef(repo, `refs/ade/checkpoints/src/${ref}`);
    await copyCheckpointRefs(repo, {
      sourceThreadId: "src",
      threadId: "dst",
      refs: [
        { from: 2, to: 1 },
        { from: 3, to: 2 },
      ],
    });
    await pruneCheckpointRefs(repo, "src", 2);
    expect(sh(repo, "for-each-ref", "refs/ade", "--format=%(refname)").split("\n")).toEqual([
      "refs/ade/checkpoints/dst/1-baseline",
      "refs/ade/checkpoints/dst/1-final",
      "refs/ade/checkpoints/src/1-baseline",
      "refs/ade/checkpoints/src/1-final",
    ]);
  });
});
