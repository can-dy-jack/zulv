import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { loadProjection, loadShell } from "../src/orchestration/projection.ts";
import { getProviderSession } from "../src/provider/providerSessions.ts";
import {
  addProject,
  ensureScratchProject,
  getProject,
  listProjects,
  updateProject,
} from "../src/workspace/projects.ts";
import { removeProject } from "../src/workspace/projectRemoval.ts";
import { CommandRejected } from "../src/orchestration/sink.ts";
import { ensureWorktree } from "../src/workspace/worktree.ts";
import { getWorktreeSetup } from "../src/workspace/worktreeSetupState.ts";
import {
  cleanupKeptWorktrees,
  listManagedWorktrees,
  otherWorktreeUsers,
  removeManagedWorktree,
  resolveReusableWorktree,
} from "../src/workspace/worktreeCleanup.ts";
import {
  ended,
  fakeAgentAdapter,
  id,
  messageCommand,
  runStatus,
  tempDir,
  waitForProjection,
  singleAgent,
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
    agents: singleAgent(fakeAgentAdapter()),
    worktreeRoot: tempDir("ade-wt-root-"),
  });
  cores.push(core);
  return core;
}

function createThread(core: Core, repo: string, worktree: boolean, threadId = id("thread")) {
  const project = addProject(core.db, repo);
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
    expect(projection.runs[0]!.error).toContain("Failed to create the worktree");
    expect(projection.turnItems.at(-1)).toMatchObject({ type: "error" });
  });

  it("runs the project's setup command once, when the worktree is first created", async () => {
    const repo = makeRepo();
    const core = start();
    const project = addProject(core.db, repo);
    updateProject(core.db, {
      projectId: project.id,
      worktreeSetup: 'echo hi > setup-marker.txt && test -n "$ZULV_WORKTREE_PATH"',
    });
    const threadId = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    const first = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    expect(readFileSync(join(first.thread.cwd, "setup-marker.txt"), "utf8")).toBe("hi\n");

    // 第二次发消息用的是同一个 worktree,脚本不重跑
    rmSync(join(first.thread.cwd, "setup-marker.txt"));
    const second = messageCommand(threadId, "again");
    core.sink.dispatch(second);
    await waitForProjection(core, threadId, (p) => runStatus(p, second.runId) === "completed");
    expect(existsSync(join(first.thread.cwd, "setup-marker.txt"))).toBe(false);
    // 没有失败提示
    expect(
      loadProjection(core.db, threadId)!.turnItems.some((item) => item.type === "notice"),
    ).toBe(false);
  });

  it("posts a notice but still runs when the setup command fails", async () => {
    const repo = makeRepo();
    const core = start();
    const project = addProject(core.db, repo);
    updateProject(core.db, {
      projectId: project.id,
      worktreeSetup: "echo setup-went-wrong >&2; exit 3",
    });
    const threadId = createThread(core, repo, true);
    const command = messageCommand(threadId, "please edit");
    core.sink.dispatch(command);

    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);

    expect(runStatus(projection, command.runId)).not.toBe("failed");
    const notice = projection.turnItems.find((item) => item.type === "notice");
    expect(notice?.message?.key).toBe("worktree.setupFailed");
    expect(notice?.text).toContain("setup-went-wrong");
    // worktree 照常可用
    expect(existsSync(join(projection.thread.cwd, "created.txt"))).toBe(true);
    // 进度记录:worktree 建好了,创建后命令失败并留下原因(界面据此显示重试)
    const progress = getWorktreeSetup(projection.thread.worktree!.path);
    expect(progress).toMatchObject({
      phase: "done",
      output: expect.stringContaining("setup-went-wrong"),
    });
    expect(progress?.stages.map((stage) => [stage.id, stage.status])).toEqual([
      ["create", "done"],
      ["copy", "skipped"],
      ["setup", "failed"],
    ]);
  });

  it("records progress while the setup command runs, then drops it once everything went fine", async () => {
    const repo = makeRepo();
    const core = start();
    const project = addProject(core.db, repo);
    updateProject(core.db, { projectId: project.id, worktreeSetup: "echo installing; sleep 1" });
    const threadId = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    const worktree = (
      await waitForProjection(core, threadId, (p) => p.thread.worktree !== undefined)
    ).thread.worktree!;
    const deadline = Date.now() + 10_000;
    let running = getWorktreeSetup(worktree.path);
    while (running?.stages.find((stage) => stage.id === "setup")?.status !== "running") {
      if (Date.now() > deadline)
        throw new Error(`setup never seen running: ${JSON.stringify(running)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running = getWorktreeSetup(worktree.path);
    }
    expect(running).toMatchObject({ phase: "running" });
    expect(running?.stages[0]?.status).toBe("done");
    await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    expect(getWorktreeSetup(worktree.path)).toMatchObject({ phase: "done" });
    expect(getWorktreeSetup(worktree.path)?.output).toBeUndefined();
  });

  it("keeps the reason when the worktree could not be created", async () => {
    const repo = makeRepo();
    const core = start();
    const project = addProject(core.db, repo);
    const threadId = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
      worktree: true,
      baseBranch: "nope",
    });
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    await waitForProjection(core, threadId, (p) => p.runs.some((run) => run.status === "failed"));
    const path = loadProjection(core.db, threadId)!.thread.worktree!.path;
    expect(getWorktreeSetup(path)).toMatchObject({
      phase: "failed",
      output: expect.stringContaining("nope"),
    });
    expect(getWorktreeSetup(path)?.stages[0]).toMatchObject({ id: "create", status: "failed" });
  });

  it("produces a whole-branch diff including uncommitted and untracked changes", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);

    const diff = await core.checkpoints.getWorktreeDiff({ threadId });

    expect(diff).not.toBeNull();
    expect(diff!.patch).toContain("+changed"); // 对已提交文件的未提交改动
    expect(diff!.patch).toContain("created.txt"); // 未跟踪文件也算
    // 快照用的临时 ref 不留下来
    expect(
      sh(repo, "for-each-ref", "--format=%(refname)", `refs/ade/checkpoints/${threadId}/`),
    ).not.toContain("branch-snapshot");

    const files = await core.checkpoints.listDiffFiles({ threadId });
    expect(files?.some((file) => file.path === "created.txt")).toBe(true);
    const one = await core.checkpoints.getWorktreeDiff({ threadId, path: "created.txt" });
    expect(one!.patch).toContain("created.txt");
    expect(one!.patch).not.toContain("existing.txt");

    // 普通线程没有整分支 diff
    const plain = createThread(core, repo, false);
    expect(await core.checkpoints.listDiffFiles({ threadId: plain })).toBeNull();
    expect(await core.checkpoints.getWorktreeDiff({ threadId: plain })).toBeNull();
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

/** 等某类副作用全部结束(succeeded/failed/cancelled)。副作用没有事件,只能轮询库。 */
async function settled(core: Core, type: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const rows = core.db
      .prepare("SELECT status, last_error FROM effect_outbox WHERE effect_type = ?")
      .all(type) as { status: string; last_error: string | null }[];
    if (rows.length > 0 && rows.every((r) => !["pending", "running"].includes(r.status)))
      return rows;
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${type}: ${JSON.stringify(rows)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const refs = (repo: string) => sh(repo, "for-each-ref", "refs/ade", "--format=%(refname)");

describe("deleting a thread", () => {
  async function worktreeThreadWithRun(core: Core, repo: string) {
    const threadId = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    return { threadId, worktree: projection.thread.worktree! };
  }

  it("discards the worktree, its branch and the checkpoint refs on request", async () => {
    const repo = makeRepo();
    const core = start();
    const { threadId, worktree } = await worktreeThreadWithRun(core, repo);
    expect(refs(repo)).not.toBe("");
    expect(core.sessions.count()).toBe(1);

    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: true,
    });
    const [cleanup] = await settled(core, "thread.cleanup");

    expect(cleanup).toMatchObject({ status: "succeeded" });
    expect(existsSync(worktree.path)).toBe(false);
    expect(sh(repo, "branch", "--list", worktree.branch)).toBe("");
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(refs(repo)).toBe("");
    expect(sh(repo, "status", "--short")).toBe("");
    expect(core.sessions.count()).toBe(0);
    expect(loadProjection(core.db, threadId)).toBeNull();
    expect(loadShell(core.db).threads).toEqual([]);
  });

  it("can keep the worktree and branch while still removing the thread and its refs", async () => {
    const repo = makeRepo();
    const core = start();
    const { threadId, worktree } = await worktreeThreadWithRun(core, repo);

    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    await settled(core, "thread.cleanup");

    expect(existsSync(join(worktree.path, "created.txt"))).toBe(true);
    expect(sh(repo, "branch", "--list", worktree.branch)).toContain(worktree.branch);
    // 检查点 ref 随线程清掉;base ref 随分支保留(它是这个分支的对比基准)
    expect(refs(repo)).toBe(`refs/ade/worktree-base/${threadId}`);
    expect(loadProjection(core.db, threadId)).toBeNull();
  });

  it("deletes a plain thread without touching the project directory", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, false);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    const status = sh(repo, "status", "--short");

    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: true,
    });
    const [cleanup] = await settled(core, "thread.cleanup");

    expect(cleanup).toMatchObject({ status: "succeeded" });
    expect(sh(repo, "status", "--short")).toBe(status);
    expect(existsSync(join(repo, "created.txt"))).toBe(true);
    expect(refs(repo)).toBe("");
  });

  it("refuses while a run is active, then works once it has ended", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, true);
    const command = messageCommand(threadId, "please write");
    core.sink.dispatch(command);
    const waiting = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "waiting",
    );
    const del = {
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: true,
    } as const;

    expect(() => core.sink.dispatch(del)).toThrow("Stop the run and clear the queue first.");
    expect(existsSync(waiting.thread.worktree!.path)).toBe(true);

    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: command.runId,
    });
    await waitForProjection(core, threadId, ended);
    core.sink.dispatch({ ...del, commandId: id("cmd") });
    await settled(core, "thread.cleanup");

    expect(existsSync(waiting.thread.worktree!.path)).toBe(false);
  });

  it("drops the thread's stored provider session id and its projection rows", async () => {
    const repo = makeRepo();
    const core = start();
    const { threadId } = await worktreeThreadWithRun(core, repo);
    expect(getProviderSession(core.db, threadId, "acp")).not.toBeNull();

    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: true,
    });
    await settled(core, "thread.cleanup");

    expect(getProviderSession(core.db, threadId, "acp")).toBeNull();
    for (const table of ["projection_runs", "projection_turn_items", "projection_checkpoints"])
      expect(
        core.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE thread_id = ?`).get(threadId),
      ).toEqual({ n: 0 });
  });

  it("lists kept worktrees and removes them on request, but not while in use", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    const worktree = projection.thread.worktree!;

    // 线程还在时:列出来但标记使用中,直接删会被拒绝
    const listed = await listManagedWorktrees(core.db, core.worktreeRoot);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ path: worktree.path, inUse: true, changedFiles: 3 });
    await expect(removeManagedWorktree(core.db, core.worktreeRoot, worktree.path)).rejects.toThrow(
      "still in use",
    );

    // 保留着删掉线程后:可清理,删掉后目录、分支、base ref 都没了
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    await settled(core, "thread.cleanup");
    const [kept] = await listManagedWorktrees(core.db, core.worktreeRoot);
    expect(kept).toMatchObject({ path: worktree.path, inUse: false });

    await removeManagedWorktree(core.db, core.worktreeRoot, kept!.path);
    expect(existsSync(worktree.path)).toBe(false);
    expect(sh(repo, "branch", "--list", worktree.branch)).toBe("");
    expect(refs(repo)).toBe("");
    expect(await listManagedWorktrees(core.db, core.worktreeRoot)).toEqual([]);
  });

  it("is retried safely after a restart that interrupted the cleanup", async () => {
    const repo = makeRepo();
    const dbDir = tempDir("ade-db-");
    const dbPath = join(dbDir, "ade.sqlite");
    const root = tempDir("ade-wt-root-");
    const open = () => {
      const core = startCore({
        dbPath,
        agents: singleAgent(fakeAgentAdapter()),
        worktreeRoot: root,
      });
      cores.push(core);
      return core;
    };
    const first = open();
    const { threadId, worktree } = await worktreeThreadWithRun(first, repo);
    await first.worker.stop();
    first.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: true,
    });
    // 副作用已入队但还没执行就"崩溃"
    first.db
      .prepare("UPDATE effect_outbox SET status = 'running' WHERE effect_type = 'thread.cleanup'")
      .run();
    await first.close();

    const second = open();
    await settled(second, "thread.cleanup");

    expect(existsSync(worktree.path)).toBe(false);
    expect(refs(repo)).toBe("");
  });
});

describe("removing a project", () => {
  // 分支名取线程 id 的前 8 位:同一个仓库里两个 worktree 线程要用前缀不同的 id
  async function editedWorktreeThread(core: Core, repo: string) {
    const threadId = createThread(core, repo, true, randomUUID());
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    return { threadId, worktree: projection.thread.worktree! };
  }

  it("deletes its threads, worktrees (kept ones too) and refs, and hides the project", async () => {
    const repo = makeRepo();
    const core = start();
    // 之前删线程时保留下来的 worktree
    const kept = await editedWorktreeThread(core, repo);
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId: kept.threadId,
      discardWorktree: false,
    });
    await settled(core, "thread.cleanup");
    const live = await editedWorktreeThread(core, repo);
    const plain = createThread(core, repo, false);
    const project = addProject(core.db, repo);

    await removeProject(core, { projectId: project.id, discardWorktrees: true });
    await settled(core, "thread.cleanup");

    expect(loadProjection(core.db, live.threadId)).toBeNull();
    expect(loadProjection(core.db, plain)).toBeNull();
    expect(loadShell(core.db).threads).toEqual([]);
    expect(listProjects(core.db).map((p) => p.id)).not.toContain(project.id);
    expect(getProject(core.db, project.id)).toBeNull();
    for (const { worktree } of [kept, live]) {
      expect(existsSync(worktree.path)).toBe(false);
      expect(sh(repo, "branch", "--list", worktree.branch)).toBe("");
    }
    expect(refs(repo)).toBe("");
    expect(sh(repo, "status", "--short")).toBe("");
  });

  it("can keep the worktrees on disk", async () => {
    const repo = makeRepo();
    const core = start();
    const { threadId, worktree } = await editedWorktreeThread(core, repo);
    const project = addProject(core.db, repo);

    await removeProject(core, { projectId: project.id, discardWorktrees: false });
    await settled(core, "thread.cleanup");

    expect(loadProjection(core.db, threadId)).toBeNull();
    expect(existsSync(join(worktree.path, "created.txt"))).toBe(true);
    expect(sh(repo, "branch", "--list", worktree.branch)).toContain(worktree.branch);
    expect(refs(repo)).toBe(`refs/ade/worktree-base/${threadId}`);
  });

  it("refuses while a thread is running and leaves everything in place", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, true);
    const command = messageCommand(threadId, "please write");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, (p) => runStatus(p, command.runId) === "waiting");
    const project = addProject(core.db, repo);

    await expect(
      removeProject(core, { projectId: project.id, discardWorktrees: true }),
    ).rejects.toThrow("still running");
    expect(loadProjection(core.db, threadId)).not.toBeNull();
    expect(getProject(core.db, project.id)).not.toBeNull();
  });

  it("refuses the scratch project", async () => {
    const core = start();
    const scratch = ensureScratchProject(core.db, tempDir("ade-scratch-"));
    await expect(
      removeProject(core, { projectId: scratch.id, discardWorktrees: true }),
    ).rejects.toThrow("cannot be removed");
  });

  it("comes back with the same id and default settings when the folder is added again", async () => {
    const repo = makeRepo();
    const core = start();
    const project = addProject(core.db, repo);
    updateProject(core.db, { projectId: project.id, defaultThreadMode: "worktree" });

    await removeProject(core, { projectId: project.id, discardWorktrees: true });
    const again = addProject(core.db, repo);

    expect(again.id).toBe(project.id);
    expect(again.defaultThreadMode).toBeUndefined();
    expect(listProjects(core.db).map((p) => p.id)).toContain(project.id);
  });
});

describe("reusing a worktree", () => {
  async function ownerThread(core: Core, repo: string) {
    const threadId = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    return {
      threadId,
      projectId: projection.thread.projectId,
      worktree: projection.thread.worktree!,
    };
  }
  const reuse = async (core: Core, owner: Awaited<ReturnType<typeof ownerThread>>) => {
    const reusedWorktree = await resolveReusableWorktree(
      core.db,
      core.worktreeRoot,
      owner.projectId,
      owner.worktree.path,
      "main",
    );
    const threadId = id("thread");
    core.sink.dispatch(
      {
        type: "thread.create",
        commandId: id("cmd"),
        threadId,
        projectId: owner.projectId,
        title: "again",
        worktree: true,
        reuseWorktree: owner.worktree.path,
        baseBranch: "main",
      },
      { reusedWorktree },
    );
    return threadId;
  };
  const del = async (core: Core, threadId: string) => {
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: true,
    });
    await settled(core, "thread.cleanup");
  };

  it("starts a second thread in the same directory and branch", async () => {
    const repo = makeRepo();
    const core = start();
    const owner = await ownerThread(core, repo);
    const second = await reuse(core, owner);
    const thread = loadProjection(core.db, second)!.thread;
    expect(thread.worktree).toEqual({ ...owner.worktree, baseBranch: "main" });
    expect(thread.cwd).toBe(owner.worktree.path);
    expect(otherWorktreeUsers(core.db, owner.worktree.path, second)).toEqual([owner.threadId]);
  });

  it("keeps the worktree until the last thread using it is deleted", async () => {
    const repo = makeRepo();
    const core = start();
    const owner = await ownerThread(core, repo);
    const second = await reuse(core, owner);

    await del(core, owner.threadId);
    expect(existsSync(owner.worktree.path)).toBe(true);
    expect(sh(repo, "branch", "--list", owner.worktree.branch)).not.toBe("");

    await del(core, second);
    expect(existsSync(owner.worktree.path)).toBe(false);
    expect(sh(repo, "branch", "--list", owner.worktree.branch)).toBe("");
    expect(refs(repo)).toBe("");
  });

  it("reuses a kept worktree, and refuses other projects' and unknown paths", async () => {
    const repo = makeRepo();
    const core = start();
    const owner = await ownerThread(core, repo);
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId: owner.threadId,
      discardWorktree: false,
    });
    await settled(core, "thread.cleanup");

    const second = await reuse(core, owner);
    expect(loadProjection(core.db, second)!.thread.worktree?.path).toBe(owner.worktree.path);

    const other = addProject(core.db, makeRepo());
    await expect(
      resolveReusableWorktree(core.db, core.worktreeRoot, other.id, owner.worktree.path, undefined),
    ).rejects.toThrow("does not belong");
    await expect(
      resolveReusableWorktree(
        core.db,
        core.worktreeRoot,
        owner.projectId,
        join(core.worktreeRoot, owner.projectId.slice(0, 8), "nope"),
        undefined,
      ),
    ).rejects.toThrow("no longer exists");
  });

  it("rejects a reuse the server has not verified", () => {
    const repo = makeRepo();
    const core = start();
    const project = addProject(core.db, repo);
    const command = {
      type: "thread.create" as const,
      commandId: id("cmd"),
      threadId: id("thread"),
      projectId: project.id,
      title: "t",
      worktree: true,
      reuseWorktree: "/somewhere",
    };
    expect(() => core.sink.dispatch(command)).toThrow(CommandRejected);
  });
});

describe("cleaning up kept worktrees", () => {
  async function keptWorktree(core: Core, repo: string, name: string) {
    const project = listProjects(core.db)[0] ?? addProject(core.db, repo);
    const path = join(core.worktreeRoot, project.id.slice(0, 8), name);
    const branch = `zulv/${name}`;
    await ensureWorktree(repo, name, { path, branch });
    return { path, branch };
  }
  const commitIn = (cwd: string) => {
    writeFileSync(join(cwd, "new.txt"), "x\n");
    sh(cwd, "add", "-A");
    sh(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "work");
  };

  it("removes only the clean, fully merged, idle ones", async () => {
    const repo = makeRepo();
    const core = start();
    const clean = await keptWorktree(core, repo, "clean");
    const dirty = await keptWorktree(core, repo, "dirty");
    const ahead = await keptWorktree(core, repo, "ahead");
    writeFileSync(join(dirty.path, "wip.txt"), "x\n");
    commitIn(ahead.path);

    const result = await cleanupKeptWorktrees(core.db, core.worktreeRoot, { inactiveDays: 0 });
    expect(result.removed.map((item) => item.path)).toEqual([clean.path]);
    expect(result.kept).toBe(2);
    expect(existsSync(clean.path)).toBe(false);
    expect(sh(repo, "branch", "--list", clean.branch)).toBe("");
    expect(existsSync(dirty.path)).toBe(true);
    expect(existsSync(ahead.path)).toBe(true);
  });

  it("leaves recently used worktrees alone until they have been idle long enough", async () => {
    const repo = makeRepo();
    const core = start();
    const fresh = await keptWorktree(core, repo, "fresh");
    const week = 7 * 24 * 60 * 60 * 1000;
    expect(await cleanupKeptWorktrees(core.db, core.worktreeRoot, { inactiveDays: 7 })).toEqual({
      removed: [],
      kept: 1,
    });
    const later = await cleanupKeptWorktrees(core.db, core.worktreeRoot, {
      inactiveDays: 7,
      nowMs: Date.now() + week + 60_000,
    });
    expect(later.removed.map((item) => item.path)).toEqual([fresh.path]);
  });

  it("never touches a worktree a thread is using", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo, true);
    core.sink.dispatch(messageCommand(threadId, "please edit"));
    const projection = await waitForProjection(core, threadId, (p) => p.checkpoints.length > 0);
    const result = await cleanupKeptWorktrees(core.db, core.worktreeRoot, { inactiveDays: 0 });
    expect(result).toEqual({ removed: [], kept: 0 });
    expect(existsSync(projection.thread.worktree!.path)).toBe(true);
  });
});
