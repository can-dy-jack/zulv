import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type {
  AdapterEvent,
  ProviderAdapter,
  ProviderSession,
} from "@zulv/provider-core/server/adapter";
import { RESTART_MESSAGE, startCore, type Core } from "../src/core.ts";
import {
  count,
  createThread,
  fakeAgentAdapter,
  messageCommand,
  tempDir,
  waitForProjection,
  ended,
  runStatus,
  singleAgent,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(dbPath: string, options: Partial<Parameters<typeof startCore>[0]> = {}) {
  const core = startCore({ dbPath, agents: singleAgent(fakeAgentAdapter(), "stuck"), ...options });
  cores.push(core);
  return core;
}

/** 一个"回合永远不结束"的会话:发一点文本、一个进行中的工具调用、一个审批请求,然后就卡住(像被 kill -9 时那样)。 */
const stuckAdapter = (): ProviderAdapter => ({
  id: "stuck",
  capabilities: { approvals: true },
  listModels: async () => ({ models: [], currentId: null }),
  inspect: async () => ({ version: null, auth: "unknown" }),
  async openSession(): Promise<ProviderSession> {
    let listener: (event: AdapterEvent) => void = () => {};
    return {
      nativeSessionId: "stuck-session",
      resumed: false,
      onEvent: (l) => (listener = l),
      onClosed: () => {},
      setContextWindow: async () => {},
      setRuntimeMode: async () => {},
      compaction: () => ({ native: false, instructions: false, automatic: false }),
      startTurn({ runId }) {
        listener({
          type: "item.delta",
          runId,
          nativeKey: "a:1",
          itemType: "assistant_message",
          text: "partial",
        });
        listener({
          type: "item.updated",
          runId,
          nativeKey: "t:1",
          item: {
            type: "tool_call",
            status: "running",
            text: "Run tests",
            tool: { kind: "execute", nativeId: "1" },
          },
        });
        listener({
          type: "request.opened",
          runId,
          nativeKey: "p:1",
          title: "Run tests",
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        });
      },
      interruptTurn() {},
      respondToRequest() {},
      async setModel() {},
      async setThinkingLevel() {},
      modelState: () => ({ modelId: null, thinking: null }),
      async close() {},
    };
  },
});

describe("crash recovery", () => {
  it("marks unfinished runs as interrupted and settles everything they left behind", async () => {
    const dir = tempDir("ade-db-");
    const dbPath = join(dir, "ade.sqlite");
    const first = start(dbPath, { agents: singleAgent(stuckAdapter()), flushMs: 0 });
    const { threadId } = createThread(first);
    const command = messageCommand(threadId, "go");
    first.sink.dispatch(command);
    await waitForProjection(
      first,
      threadId,
      (p) =>
        runStatus(p, command.runId) === "waiting" &&
        p.turnItems.some((i) => i.type === "assistant_message"),
    );
    await first.close();

    const second = start(dbPath);
    const projection = await waitForProjection(second, threadId, ended);

    expect(projection.runs[0]).toMatchObject({ status: "interrupted", error: RESTART_MESSAGE });
    expect(projection.runs[0]!.completedAt).not.toBeNull();
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
    expect(projection.turnItems.find((i) => i.type === "tool_call")).toMatchObject({
      status: "failed",
    });
    expect(projection.turnItems.find((i) => i.type === "assistant_message")).toMatchObject({
      status: "completed",
      text: "partial",
    });
    expect(projection.turnItems.at(-1)).toMatchObject({
      type: "error",
      text: RESTART_MESSAGE,
      message: { key: "run.restarted" },
    });
    expect(projection.runtimeRequests[0]!.status).toBe("cancelled");
    expect(
      second.db
        .prepare("SELECT status FROM effect_outbox WHERE effect_type = 'provider-turn.start'")
        .get(),
    ).toMatchObject({ status: "succeeded" });
  });

  it("accepts a new message right after recovery", async () => {
    const dir = tempDir("ade-db-");
    const dbPath = join(dir, "ade.sqlite");
    const first = start(dbPath, { agents: singleAgent(stuckAdapter()), flushMs: 0 });
    const { threadId } = createThread(first);
    first.sink.dispatch(messageCommand(threadId, "go"));
    await waitForProjection(first, threadId, (p) => p.runs[0]?.status === "waiting");
    await first.close();

    const second = start(dbPath);
    await waitForProjection(second, threadId, ended);
    const next = messageCommand(threadId, "again");
    second.sink.dispatch(next);
    const projection = await waitForProjection(
      second,
      threadId,
      (p) => runStatus(p, next.runId) === "completed",
    );

    expect(projection.turnItems.at(-1)!.text).toBe("echo[resumed]: again ");
    expect(projection.turnItems.map((i) => i.ordinal)).toEqual(
      projection.turnItems.map((i) => i.ordinal).sort((a, b) => a - b),
    );
  });

  it("continues with queued messages after recovering an interrupted run", async () => {
    const dir = tempDir("ade-db-");
    const dbPath = join(dir, "ade.sqlite");
    const first = start(dbPath, { agents: singleAgent(stuckAdapter()), flushMs: 0 });
    const { threadId } = createThread(first);
    const running = messageCommand(threadId, "go");
    first.sink.dispatch(running);
    const queued = messageCommand(threadId, "queued across the restart");
    first.sink.dispatch(queued);
    await waitForProjection(first, threadId, (p) => runStatus(p, running.runId) === "waiting");
    await first.close();

    const second = start(dbPath);
    const projection = await waitForProjection(
      second,
      threadId,
      (p) => runStatus(p, queued.runId) === "completed",
    );

    expect(runStatus(projection, running.runId)).toBe("interrupted");
    expect(projection.turnItems.at(-1)!.text).toBe("echo[resumed]: queued across the restart ");
  });

  it("cancels process-bound effects that were still queued when the process died", async () => {
    const dir = tempDir("ade-db-");
    const dbPath = join(dir, "ade.sqlite");
    const first = start(dbPath, { agents: singleAgent(stuckAdapter()), flushMs: 0 });
    const { threadId } = createThread(first);
    await first.worker.stop();
    first.sink.dispatch(messageCommand(threadId, "queued but never run"));
    await first.close();

    const second = start(dbPath);
    await waitForProjection(second, threadId, ended);

    expect(second.db.prepare("SELECT status, last_error FROM effect_outbox").get()).toMatchObject({
      status: "cancelled",
      last_error: expect.stringContaining("server process ended"),
    });
  });

  it("re-queues an interrupted checkpoint capture and delivers the summary after restart", async () => {
    const dir = tempDir("ade-db-");
    const dbPath = join(dir, "ade.sqlite");
    const repo = tempDir("ade-git-");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    writeFileSync(join(repo, "existing.txt"), "one\n");
    execFileSync("git", ["add", "-A"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "i"], {
      cwd: repo,
    });

    const first = start(dbPath);
    const { threadId } = createThread(first, repo);
    first.sink.dispatch(messageCommand(threadId, "please edit"));
    await waitForProjection(first, threadId, (p) => p.checkpoints.length > 0);
    await first.close();

    // 回合刚结束、检查点还没捕获完时被杀:副作用停在 running,摘要不存在
    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(dbPath);
    raw.exec(
      "UPDATE effect_outbox SET status = 'running' WHERE effect_type = 'checkpoint.capture'",
    );
    raw.exec("DELETE FROM projection_checkpoints");
    raw.close();

    const second = start(dbPath);
    const projection = await waitForProjection(second, threadId, (p) => p.checkpoints.length > 0);

    expect(projection.checkpoints[0]!.files.map((f) => f.path).sort()).toEqual([
      "created.txt",
      "existing.txt",
      "ignored.log",
    ]);
  });
});

describe("event pruning", () => {
  it("drops old events past the window but keeps the projection intact", async () => {
    const dir = tempDir("ade-db-");
    const dbPath = join(dir, "ade.sqlite");
    const first = start(dbPath);
    const { threadId } = createThread(first);
    for (let i = 0; i < 3; i += 1) {
      const command = messageCommand(threadId, `m${i}`);
      first.sink.dispatch(command);
      await waitForProjection(first, threadId, (p) => runStatus(p, command.runId) === "completed");
    }
    const before = await waitForProjection(first, threadId, ended);
    const total = count(first.db, "events");
    await first.close();

    const second = start(dbPath, { keepEvents: 10 });

    expect(count(second.db, "events")).toBe(10);
    expect(total).toBeGreaterThan(10);
    const pruned = Number(
      (
        second.db.prepare("SELECT value FROM meta WHERE key = 'pruned_through'").get() as {
          value: string;
        }
      ).value,
    );
    expect(pruned).toBe(total - 10);
    const after = await waitForProjection(second, threadId, ended);
    expect(after).toEqual(before);
  });
});
