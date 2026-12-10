import type { DomainEvent, ThreadProjection } from "@zulv/contracts";
import { createConnection, ConnectionLost, type SocketLike } from "@zulv/client-runtime/connection";
import { applyEvent, applyShellEvent } from "@zulv/client-runtime/reducer";
import { attachTerminal } from "@zulv/client-runtime/terminalSession";
import { createShellStore } from "@zulv/client-runtime/shellStore";
import type { Store } from "@zulv/client-runtime/store";
import { createThreadStore, type ThreadState } from "@zulv/client-runtime/threadStore";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createAuth, loadOrCreateToken } from "../src/api/auth.ts";
import { startCore, type Core } from "../src/core.ts";
import { allowedOriginsFor } from "../src/api/origin.ts";
import { loadProjection, loadShell } from "../src/orchestration/projection.ts";
import { startWsServer, type WsServer } from "../src/api/ws.ts";
import {
  createThread,
  ended,
  fakeAgentAdapter,
  id,
  messageCommand,
  tempDir,
  waitForProjection,
  singleAgent,
} from "./helpers.ts";

let core: Core;
let server: WsServer | undefined;
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await server?.close();
  server = undefined;
  await core?.close();
});

const listen = (port = 0) =>
  startWsServer({
    core,
    token: loadOrCreateToken(core.db),
    port,
    allowedOrigins: allowedOriginsFor([5173]),
  });

async function setup() {
  core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter()),
    terminals: { shell: "/bin/sh", shellArgs: [] },
  });
  server = await listen();
}

function makeConnection(port: number) {
  const connection = createConnection({
    createSocket: () =>
      new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: { Origin: "http://127.0.0.1:5173" },
      }) as unknown as SocketLike,
    credential: () => ({ token: loadOrCreateToken(core.db) }),
    baseDelayMs: 10,
    maxDelayMs: 40,
    random: () => 1,
  });
  cleanups.push(() => connection.stop());
  connection.start();
  return connection;
}

function waitForStore<S>(
  store: Store<S>,
  predicate: (state: S) => boolean,
  timeoutMs = 10_000,
): Promise<S> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate(store.getState())) {
        off();
        clearTimeout(timer);
        resolve(store.getState());
      }
    };
    const off = store.subscribe(check);
    const timer = setTimeout(() => {
      off();
      reject(new Error(`timed out: ${JSON.stringify(store.getState())}`));
    }, timeoutMs);
    check();
  });
}

const waitForStatus = (connection: ReturnType<typeof makeConnection>, status: string) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (connection.getStatus() === status) {
        off();
        resolve();
      }
    };
    const off = connection.subscribeStatus(check);
    check();
  });

const completed = (state: ThreadState, runId: string) =>
  state.projection?.runs.find((r) => r.id === runId)?.status === "completed";

describe("reducer parity with the server projection", () => {
  it("folding every event of a rich run reproduces loadProjection exactly", async () => {
    core = startCore({ dbPath: ":memory:", agents: singleAgent(fakeAgentAdapter()) });
    const repo = tempDir("ade-parity-");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    writeFileSync(join(repo, "existing.txt"), "one\n");
    execFileSync("git", ["add", "-A"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "i"], {
      cwd: repo,
    });
    const events: DomainEvent[] = [];
    core.bus.on("*", ({ event }) => events.push(event));
    const { threadId } = createThread(core, repo);

    const command = messageCommand(threadId, "think edit write");
    core.sink.dispatch(command);
    // 排队的消息:一条会在第一轮结束后自动开始,一条被取消
    core.sink.dispatch(messageCommand(threadId, "queued and runs"));
    const cancelled = messageCommand(threadId, "queued and cancelled");
    core.sink.dispatch(cancelled);
    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: cancelled.runId,
    });
    const waiting = await waitForProjection(core, threadId, (p) =>
      p.runtimeRequests.some((r) => r.status === "pending"),
    );
    core.sink.dispatch({
      type: "runtime-request.respond",
      commandId: id("cmd"),
      threadId,
      requestId: waiting.runtimeRequests[0]!.id,
      optionId: "allow",
    });
    await waitForProjection(core, threadId, (p) => ended(p) && p.checkpoints.length > 0);
    core.sink.dispatch(messageCommand(threadId, "second"));
    const server = await waitForProjection(core, threadId, (p) => ended(p) && p.runs.length === 4);

    const created = events.find((e) => e.type === "thread.created");
    if (created?.type !== "thread.created") throw new Error("no thread.created");
    const initial: ThreadProjection = {
      thread: created.payload,
      runs: [],
      turnItems: [],
      runtimeRequests: [],
      checkpoints: [],
    };
    const folded = events.filter((e) => e.threadId === threadId).reduce(applyEvent, initial);

    expect(new Set(events.map((e) => e.type))).toEqual(
      new Set([
        "thread.created",
        "run.created",
        "run.updated",
        "turn-item.updated",
        "runtime-request.updated",
        "checkpoint.captured",
      ]),
    );
    expect(folded).toEqual(loadProjection(core.db, threadId));
    expect(folded).toEqual(server);
    expect(server.runs.map((r) => r.status)).toEqual([
      "completed",
      "completed",
      "cancelled",
      "completed",
    ]);

    // 侧栏的线程列表也必须与服务端一致(排队/取消的 run 不算最近一次)
    const shell = events.reduce(applyShellEvent, { projects: [], threads: [] });
    expect(shell.threads).toEqual(loadShell(core.db).threads);
  });
});

describe("connection + stores", () => {
  it("syncs a thread and streams a run into the store", async () => {
    await setup();
    const { threadId } = createThread(core);
    const connection = makeConnection(server!.port);
    const thread = createThreadStore(connection, threadId);
    cleanups.push(thread.start());
    await waitForStore(thread.store, (s) => s.synced && s.projection !== null);

    const command = messageCommand(threadId, "hello there");
    await thread.send(command);
    const state = await waitForStore(thread.store, (s) => completed(s, command.runId));

    expect(state.unconfirmed).toEqual([]);
    expect(state.projection).toEqual(loadProjection(core.db, threadId));
  });

  it("reconnects after the server goes away and resumes from its cursor without loss or duplication", async () => {
    await setup();
    const { threadId } = createThread(core);
    const port = server!.port;
    const connection = makeConnection(port);
    const thread = createThreadStore(connection, threadId);
    cleanups.push(thread.start());
    const first = messageCommand(threadId, "first");
    await waitForStore(thread.store, (s) => s.synced);
    await thread.send(first);
    await waitForStore(thread.store, (s) => completed(s, first.runId));
    const cursor = thread.store.getState().sequence;

    await server!.close();
    await waitForStore(thread.store, (s) => !s.synced);
    await waitForStatus(connection, "waiting-retry");
    await expect(connection.request("listProjects")).rejects.toBeInstanceOf(ConnectionLost);

    const second = messageCommand(threadId, "second");
    core.sink.dispatch(second);
    await waitForProjection(core, threadId, (p) => ended(p) && p.runs.length === 2);
    server = await listen(port);

    const state = await waitForStore(thread.store, (s) => s.synced && completed(s, second.runId));
    expect(state.sequence).toBeGreaterThan(cursor);
    expect(state.projection).toEqual(loadProjection(core.db, threadId));
    expect(new Set(state.projection!.turnItems.map((i) => i.id)).size).toBe(
      state.projection!.turnItems.length,
    );
  });

  it("keeps an unsent command as unconfirmed and retries it idempotently with the same commandId", async () => {
    await setup();
    const { threadId } = createThread(core);
    const port = server!.port;
    const connection = makeConnection(port);
    const thread = createThreadStore(connection, threadId);
    cleanups.push(thread.start());
    await waitForStore(thread.store, (s) => s.synced);
    await server!.close();
    await waitForStatus(connection, "waiting-retry");

    const command = messageCommand(threadId, "retry me");
    await thread.send(command);
    expect(thread.store.getState().unconfirmed).toEqual([command]);

    server = await listen(port);
    await waitForStore(thread.store, (s) => s.synced);
    await thread.retry(command.commandId);
    await thread.retry(command.commandId);
    await waitForStore(thread.store, (s) => completed(s, command.runId));

    expect(thread.store.getState().unconfirmed).toEqual([]);
    expect(thread.store.getState().projection!.runs).toHaveLength(1);
    expect(thread.store.getState().commandError).toBeNull();
  });

  it("does not show a command that is merely in flight as unconfirmed", async () => {
    await setup();
    const { threadId } = createThread(core);
    const connection = makeConnection(server!.port);
    const thread = createThreadStore(connection, threadId);
    cleanups.push(thread.start());
    await waitForStore(thread.store, (s) => s.synced);

    const sending = thread.send({
      type: "thread.setThinkingLevel",
      commandId: "c-level",
      threadId,
      thinkingLevel: "high",
    });
    expect(thread.store.getState().unconfirmed).toEqual([]);
    await sending;
    expect(thread.store.getState().unconfirmed).toEqual([]);
  });

  it("records a rejection instead of keeping the command unconfirmed", async () => {
    await setup();
    const { threadId } = createThread(core);
    const connection = makeConnection(server!.port);
    const thread = createThreadStore(connection, threadId);
    cleanups.push(thread.start());
    await waitForStore(thread.store, (s) => s.synced);

    await thread.send(messageCommand(threadId, "   "));

    expect(thread.store.getState()).toMatchObject({
      unconfirmed: [],
      commandError: "Empty message.",
    });
  });

  it("keeps the shell list and projects in sync", async () => {
    await setup();
    const connection = makeConnection(server!.port);
    const shell = createShellStore(connection);
    cleanups.push(shell.start());
    await waitForStore(shell.store, (s) => s.synced);

    const project = await shell.addProject(tempDir());
    const threadId = id("thread");
    await connection.request("dispatchCommand", {
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
    });
    const command = messageCommand(threadId, "hi");
    await connection.request("dispatchCommand", command);
    const state = await waitForStore(
      shell.store,
      (s) => s.shell.threads[0]?.latestRun?.status === "completed",
    );

    expect(state.shell.projects).toEqual([project]);
    expect(state.shell.threads[0]!.thread.id).toBe(threadId);
  });

  it("streams a terminal and resumes it after a reconnect without losing or repeating output", async () => {
    await setup();
    const { threadId } = createThread(core);
    const port = server!.port;
    const connection = makeConnection(port);
    await waitForStatus(connection, "open");
    let screen = "";
    const waiters = new Set<() => void>();
    const changed = () => waiters.forEach((w) => w());
    const until = (probe: () => boolean) =>
      new Promise<void>((resolve) => {
        const check = () => probe() && (waiters.delete(check), resolve());
        waiters.add(check);
        check();
      });
    const { session } = await attachTerminal(
      connection,
      threadId,
      { cols: 80, rows: 24 },
      {
        onReset: (data) => ((screen = data), changed()),
        onData: (data) => ((screen += data), changed()),
        onExit: () => {},
      },
    );
    cleanups.push(() => session.detach());

    // 命令行回显里是 $((40+2)),只有真正的输出才是 42:等输出,而不是等回显
    session.input("echo before-drop-$((40+2))\n");
    await until(() => screen.includes("before-drop-42"));

    await server!.close();
    await waitForStatus(connection, "waiting-retry");
    core.terminals.write(threadId, "echo during-drop-$((40+2))\n");
    server = await listen(port);
    await until(() => screen.includes("during-drop-42"));
    session.input("echo after-drop-$((40+2))\n");
    await until(() => screen.includes("after-drop-42"));

    // 每个结果在屏幕上只出现一次;重连不能让输出重复(回显的命令行里是算式,不会被计入)
    for (const word of ["before-drop", "during-drop", "after-drop"])
      expect(screen.split(`${word}-42`)).toHaveLength(2);
  });

  it("pairs with a one-time code, hands back the session token, and reconnects with it", async () => {
    await setup();
    const auth = createAuth(core.db, loadOrCreateToken(core.db));
    const { code } = auth.createPairing({ label: "browser", scopes: ["read"] });
    let pendingPairing: string | null = code;
    let stored: string | null = null;
    const connection = createConnection({
      createSocket: () =>
        new WebSocket(`ws://127.0.0.1:${server!.port}/ws`, {
          headers: { Origin: "http://127.0.0.1:5173" },
        }) as unknown as SocketLike,
      credential: () =>
        pendingPairing === null ? { token: stored ?? "" } : { pairing: pendingPairing },
      onSession: (token) => {
        pendingPairing = null;
        stored = token;
      },
      baseDelayMs: 10,
      maxDelayMs: 40,
      random: () => 1,
    });
    cleanups.push(() => connection.stop());
    connection.start();
    await waitForStatus(connection, "open");

    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(connection.getServerInfo()?.scopes).toEqual(["read"]);

    // 服务端断开重连:配对码已经用掉了,这次靠会话 token 登录
    await server!.close();
    await waitForStatus(connection, "waiting-retry");
    server = await listen(server!.port);
    await waitForStatus(connection, "open");
    expect(connection.getAuthError()).toBeNull();
    expect(connection.getServerInfo()?.sessionToken).toBeUndefined();
  });

  it("shows a subscription error for an unknown thread", async () => {
    await setup();
    const connection = makeConnection(server!.port);
    const thread = createThreadStore(connection, "missing");
    cleanups.push(thread.start());
    const state = await waitForStore(thread.store, (s) => s.error !== null);
    expect(state.error).toBe("Unknown thread.");
    expect(state.synced).toBe(false);
  });
});
