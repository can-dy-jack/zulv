import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { ThreadProjection } from "@zulv/contracts";
import { startCore, type Core } from "../src/core.ts";
import { loadProjection } from "../src/orchestration/projection.ts";
import { addProject } from "../src/workspace/projects.ts";
import {
  ended,
  fakeAgentAdapter,
  id,
  messageCommand,
  singleAgent,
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
  const dir = tempDir("ade-rewind-repo-");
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
    worktreeRoot: tempDir("ade-rewind-wt-"),
  });
  cores.push(core);
  return core;
}

function createThread(core: Core, dir: string, worktree = false) {
  const project = addProject(core.db, dir);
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

/** 发一条消息并等它结束(含结束检查点)。 */
async function send(core: Core, threadId: string, text: string) {
  const command = messageCommand(threadId, text);
  core.sink.dispatch(command);
  await waitForProjection(
    core,
    threadId,
    (p) => ended(p) && p.checkpoints.some((c) => c.runId === command.runId),
  );
  return command.runId;
}

const userTexts = (p: ThreadProjection) =>
  p.turnItems.filter((item) => item.type === "user_message").map((item) => item.text);

describe("rewinding a thread", () => {
  it("drops the later turns, restores the files on request, and hands the rest to a new session", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo);
    await send(core, threadId, "hello");
    const editRun = await send(core, threadId, "please edit");
    expect(readFileSync(join(repo, "existing.txt"), "utf8")).toBe("one\nchanged\n");

    const preview = await core.checkpoints.previewRestore(threadId, 2);
    expect(preview?.files.map((file) => file.path)).toEqual([
      "created.txt",
      "delete-me.txt",
      "existing.txt",
    ]);

    const runId = id("run");
    core.sink.dispatch({
      type: "thread.rewind",
      commandId: id("cmd"),
      threadId,
      fromRunId: editRun,
      runId,
      itemId: id("item"),
      text: "something else",
      restoreFiles: true,
    });
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => p.runs.some((r) => r.id === runId) && ended(p),
    );

    expect(projection.runs.map((r) => [r.ordinal, r.status])).toEqual([
      [1, "completed"],
      [2, "completed"],
    ]);
    expect(projection.runs[1]).toMatchObject({ id: runId, rewind: "edit" });
    expect(userTexts(projection)).toEqual(["hello", "something else"]);
    // 用户自己回退:新会话是预料之中的,不再提示(之前的对话照样交接过去)
    const restarted = projection.turnItems.filter((item) => item.runId === runId);
    // 只多一条还原结果的提示
    expect(restarted.map((item) => item.message?.key ?? item.type)).toEqual([
      "user_message",
      "run.filesRestored",
      "assistant_message",
    ]);
    expect(restarted[2]!.text).toMatch(/^echo: Context handoff/);
    expect(readFileSync(join(repo, "existing.txt"), "utf8")).toBe("one\n");
    expect(existsSync(join(repo, "created.txt"))).toBe(false);
    expect(readFileSync(join(repo, "delete-me.txt"), "utf8")).toBe("bye\n");
    // 被 .gitignore 的不动;暂存区不动
    expect(existsSync(join(repo, "ignored.log"))).toBe(true);
    expect(sh(repo, "status", "--short")).toBe("");
  });

  it("keeps the files by default and fails the new turn when they cannot be restored", async () => {
    const dir = tempDir("ade-rewind-plain-");
    const core = start();
    const threadId = createThread(core, dir);
    const first = messageCommand(threadId, "hello");
    core.sink.dispatch(first);
    await waitForProjection(core, threadId, ended);

    const runId = id("run");
    core.sink.dispatch({
      type: "thread.rewind",
      commandId: id("cmd"),
      threadId,
      fromRunId: first.runId,
      runId,
      itemId: id("item"),
      restoreFiles: true,
    });
    const projection = await waitForProjection(core, threadId, (p) =>
      p.runs.some((r) => r.id === runId && r.status === "failed"),
    );
    expect(projection.runs).toHaveLength(1);
    expect(projection.turnItems.some((item) => item.message?.key === "run.restoreFailed")).toBe(
      true,
    );
  });
});

/** 回到 `fromRunId` 并还原文件,等新回合结束。 */
async function rewind(core: Core, threadId: string, fromRunId: string) {
  const runId = id("run");
  core.sink.dispatch({
    type: "thread.rewind",
    commandId: id("cmd"),
    threadId,
    fromRunId,
    runId,
    itemId: id("item"),
    text: "again",
    restoreFiles: true,
  });
  return waitForProjection(core, threadId, (p) => p.runs.some((r) => r.id === runId) && ended(p));
}

const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");

describe("restoring only this conversation's files", () => {
  it("skips files changed outside the conversation and keeps a backup", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo);
    const editRun = await send(core, threadId, "please edit");
    writeFileSync(join(repo, "existing.txt"), "mine\n");
    writeFileSync(join(repo, "notes.txt"), "notes\n");

    const preview = await core.checkpoints.previewRestore(threadId, 1);
    expect(preview).toMatchObject({
      skipped: [{ path: "existing.txt", reason: "changed" }],
      incomplete: false,
      busy: false,
    });
    expect(preview?.files.map((file) => file.path)).toEqual(["created.txt", "delete-me.txt"]);

    const projection = await rewind(core, threadId, editRun);
    expect(read(repo, "existing.txt")).toBe("mine\n");
    expect(read(repo, "notes.txt")).toBe("notes\n");
    expect(existsSync(join(repo, "created.txt"))).toBe(false);
    expect(read(repo, "delete-me.txt")).toBe("bye\n");

    const notice = projection.turnItems.find((item) => item.message?.key === "run.filesRestored");
    expect(notice?.message?.params).toMatchObject({ count: "2", skipped: "1" });
    // 备份是还原前的工作区,清检查点时不会被一起删掉
    const backup = String(notice?.message?.params?.["backup"]);
    expect(sh(repo, "show", `${backup}:created.txt`)).not.toBe("");
    expect(sh(repo, "show", `${backup}:existing.txt`)).toBe("mine");
  });

  it("keeps a change made before the conversation first touched the file", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo);
    const firstRun = await send(core, threadId, "hello");
    writeFileSync(join(repo, "existing.txt"), "mine\n");
    await send(core, threadId, "please edit");

    await rewind(core, threadId, firstRun);
    expect(read(repo, "existing.txt")).toBe("mine\n");
  });

  it("leaves alone what another conversation changed afterwards", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo);
    await send(core, threadId, "please edit");
    const other = createThread(core, repo);
    await send(core, other, "please edit");

    const preview = await core.checkpoints.previewRestore(threadId, 1);
    expect(preview?.skipped.map((file) => file.path)).toContain("existing.txt");
    expect(preview?.files.map((file) => file.path)).not.toContain("existing.txt");
  });

  it("refuses while another conversation is running in the same directory", async () => {
    const repo = makeRepo();
    const core = start();
    const threadId = createThread(core, repo);
    const editRun = await send(core, threadId, "please edit");
    const other = createThread(core, repo);
    core.sink.dispatch(messageCommand(other, "hang"));
    await waitForProjection(core, other, (p) => p.runs.some((r) => r.status === "running"));

    expect(await core.checkpoints.isWorkingTreeBusy(threadId)).toBe(true);
    expect((await core.checkpoints.previewRestore(threadId, 1))?.busy).toBe(true);
    await expect(core.checkpoints.restoreFiles(threadId, 1)).rejects.toThrow("running");
    expect(existsSync(join(repo, "created.txt"))).toBe(true);
    expect(editRun).toBeTruthy();
  });
});

describe("forking a thread", () => {
  it("copies the conversation and starts the worktree from the fork point's files", async () => {
    const repo = makeRepo();
    const core = start();
    const source = createThread(core, repo, true);
    const editRun = await send(core, source, "please edit");
    await send(core, source, "hello");

    // worktree 的分支名取 threadId 的前 8 个字符:和源线程错开
    const threadId = id("forked");
    core.sink.dispatch({
      type: "thread.fork",
      commandId: id("cmd"),
      threadId,
      sourceThreadId: source,
      throughRunId: editRun,
      title: "branch",
    });
    const copied = loadProjection(core.db, threadId)!;
    expect(copied.thread).toMatchObject({
      title: "branch",
      forkedFrom: { threadId: source, throughOrdinal: 1 },
    });
    expect(userTexts(copied)).toEqual(["please edit"]);
    expect(copied.checkpoints).toHaveLength(1);

    const next = messageCommand(threadId, "go on");
    core.sink.dispatch(next);
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => p.runs.some((r) => r.id === next.runId) && ended(p),
    );
    expect(userTexts(projection)).toEqual(["please edit", "go on"]);
    // 分支后的第一轮:前文照样交接,但不提示"开启了新会话"(分支分隔线已经说明了)
    const first = projection.turnItems.filter((item) => item.runId === next.runId);
    expect(first.map((item) => item.type)).toEqual(["user_message", "assistant_message"]);
    expect(first[1]!.text).toMatch(/^echo: Context handoff/);
    const worktree = projection.thread.worktree!.path;
    expect(readFileSync(join(worktree, "existing.txt"), "utf8")).toBe("one\nchanged\n");
    expect(existsSync(join(worktree, "created.txt"))).toBe(true);
    expect(existsSync(join(worktree, "delete-me.txt"))).toBe(false);
    // 分支点的文件是未提交的改动,分支本身从当时的 HEAD 切出
    expect(sh(worktree, "log", "--oneline")).toBe(sh(repo, "log", "--oneline"));
    expect(sh(worktree, "status", "--short").split("\n").sort()).toEqual([
      " D delete-me.txt",
      " M existing.txt",
      "?? created.txt",
    ]);
  });
});
