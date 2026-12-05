import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { addProject } from "../src/projects.ts";
import { CommandRejected } from "../src/sink.ts";
import {
  ended,
  fakeAgentAdapter,
  id,
  messageCommand,
  runStatus,
  tempDir,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();

function makeRepo() {
  const dir = tempDir("ade-wt-repo-");
  sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "*.log\n");
  writeFileSync(join(dir, "existing.txt"), "one\n");
  writeFileSync(join(dir, "delete-me.txt"), "bye\n");
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  return dir;
}

function start() {
  const core = startCore({
    dbPath: ":memory:",
    adapter: fakeAgentAdapter(),
    worktreeRoot: tempDir("ade-wt-root-"),
  });
  cores.push(core);
  return core;
}

function createThread(core: Core, repo: string, worktree: boolean) {
  const project = addProject(core.db, repo);
  const threadId = id("thread");
  core.sink.dispatch({
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId: project.id,
    title: "t",
    ...(worktree ? { worktree: true } : {}),
  });
  return threadId;
}

describe("thread worktrees", () => {
  it("runs the agent inside the worktree and leaves the project directory alone", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, true);
    const command = messageCommand(threadId, "please edit");
    core.sink.dispatch(command);

    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);

    const { thread } = projection;
    expect(thread.worktree?.branch).toBe(`zulv/${threadId.slice(0, 8)}`);
    expect(thread.cwd).toBe(thread.worktree?.path);
    expect(readFileSync(join(thread.cwd, "existing.txt"), "utf8")).toBe("one\nchanged\n");
    expect(existsSync(join(thread.cwd, "created.txt"))).toBe(true);
    // 项目目录原封不动
    expect(sh(repo, "status", "--short")).toBe("");
    expect(readFileSync(join(repo, "existing.txt"), "utf8")).toBe("one\n");
    expect(existsSync(join(repo, "created.txt"))).toBe(false);
    expect(sh(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    // 检查点在 worktree 里同样可用
    expect([...projection.checkpoints[0]!.files].map((f) => f.path).sort()).toEqual([
      "created.txt",
      "delete-me.txt",
      "existing.txt",
    ]);
    const diff = await core.checkpoints.getTurnDiff({ threadId, runId: command.runId });
    expect(diff.patch).toContain("+changed");
  });

  it("keeps two threads on the same repository isolated from each other", async () => {
    const repo = makeRepo();
    const core = start();
    const a = createThread(core, repo, true);
    const b = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(a, "please edit"));
    core.sink.dispatch(messageCommand(b, "just chat"));

    const [pa, pb] = await Promise.all([
      waitForProjection(core, a, (p) => p.checkpoints.length > 0),
      waitForProjection(core, b, (p) => ended(p) && p.checkpoints.length > 0),
    ]);

    expect(pa.thread.cwd).not.toBe(pb.thread.cwd);
    expect(existsSync(join(pa.thread.cwd, "created.txt"))).toBe(true);
    expect(existsSync(join(pb.thread.cwd, "created.txt"))).toBe(false);
    expect(pb.checkpoints[0]!.files).toEqual([]);
    expect(sh(repo, "status", "--short")).toBe("");
  });

  it("reuses the same worktree for later messages in the thread", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, true);
    const first = messageCommand(threadId, "please edit");
    core.sink.dispatch(first);
    await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    const second = messageCommand(threadId, "again");
    core.sink.dispatch(second);

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, second.runId) === "completed",
    );

    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    expect(projection.turnItems.at(-1)!.text).toContain("again");
  });

  it("does nothing special for a normal thread", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, false);
    core.sink.dispatch(messageCommand(threadId, "please edit"));

    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);

    expect(projection.thread.worktree).toBeUndefined();
    expect(projection.thread.cwd).toBe(addProject(core.db, repo).rootPath);
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(existsSync(join(repo, "created.txt"))).toBe(true);
  });

  it("fails the run with a clear message when the worktree cannot be created", async () => {
    const repo = tempDir("ade-wt-empty-");
    sh(repo, "init", "-q", "-b", "main");
    const core = start();
    const threadId = createThread(core, repo, true);
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.runs[0]!.error).toContain("创建 worktree 失败");
    expect(projection.turnItems.at(-1)).toMatchObject({ type: "error" });
  });

  it("rejects a worktree thread for a project that is not a Git repository", () => {
    const core = start();
    const project = addProject(core.db, tempDir("ade-plain-"));
    expect(() =>
      core.sink.dispatch({
        type: "thread.create",
        commandId: id("cmd"),
        threadId: id("thread"),
        projectId: project.id,
        title: "t",
        worktree: true,
      }),
    ).toThrow(CommandRejected);
  });
});
