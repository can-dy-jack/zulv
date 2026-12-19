import { SCRATCH_PROJECT_ID } from "@zulv/contracts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { loadOrCreateToken } from "../src/api/auth.ts";
import { startCore, type Core, type CoreOptions } from "../src/core.ts";
import { allowedOriginsFor } from "../src/api/origin.ts";
import { applyEvent, loadProjection } from "../src/orchestration/projection.ts";
import { invalidateGitStatus } from "../src/workspace/gitStatus.ts";
import { addProject, updateProject } from "../src/workspace/projects.ts";
import { ensureWorktree } from "../src/workspace/worktree.ts";
import { getSlashCommands, saveSlashCommands } from "../src/provider/slashCommands.ts";
import { startWsServer, type WsServer } from "../src/api/ws.ts";
import {
  createThread,
  ended,
  FAKE_AGENT,
  fakeAgentAdapter,
  id,
  messageCommand,
  runStatus,
  tempDir,
  waitForProjection,
  singleAgent,
} from "./helpers.ts";
import { TestClient } from "./wsClient.ts";

let core: Core;
let server: WsServer;
let token: string;
const clients: TestClient[] = [];

async function setup(
  options: {
    maxBufferedBytes?: number;
    helloTimeoutMs?: number;
    mode?: "dev" | "prod";
    channel?: "dev" | "prod";
    diagnostics?: boolean;
    agents?: ReturnType<typeof singleAgent>;
    titleGenerator?: CoreOptions["titleGenerator"];
  } = {},
) {
  const { agents, titleGenerator, ...serverOptions } = options;
  core = startCore({
    dbPath: ":memory:",
    agents: agents ?? singleAgent(fakeAgentAdapter()),
    ...(titleGenerator === undefined ? {} : { titleGenerator }),
    worktreeRoot: tempDir("ade-wt-root-"),
    scratchRoot: join(tempDir("ade-scratch-"), "scratch"),
    terminals: { shell: "/bin/sh", shellArgs: [] },
  });
  token = loadOrCreateToken(core.db);
  server = await startWsServer({
    core,
    token,
    port: 0,
    allowedOrigins: allowedOriginsFor([5173]),
    ...serverOptions,
  });
}

const connect = async () => {
  const client = await TestClient.authed(server.port, token);
  clients.push(client);
  return client;
};

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await server?.close();
  await core?.close();
});

const dispatch = (client: TestClient, command: object) =>
  client.request("dispatchCommand", command);
const seqs = (items: any[]) =>
  items.filter((i) => i.kind === "event").map((i) => i.sequence as number);

describe("ws auth", () => {
  it("closes the connection when the first frame is not hello", async () => {
    await setup();
    const client = await TestClient.open(server.port);
    clients.push(client);
    client.send({ method: "listProjects" } as never);
    expect(await client.closed).toBe(1008);
    expect(client.frames.some((f) => f.result !== undefined)).toBe(false);
  });

  it("greets the client with its scopes and the server mode", async () => {
    await setup();
    const client = await TestClient.open(server.port);
    clients.push(client);
    expect(await client.request("hello", { token })).toEqual({
      mode: "prod",
      channel: "prod",
      diagnostics: false,
      scopes: ["read", "write", "terminal", "admin"],
      // 测试客户端从回环地址、带本机 Origin 连上来
      localClient: true,
    });
  });

  it("reports the release channel, following the mode by default", async () => {
    await setup({ mode: "dev" });
    const client = await TestClient.open(server.port);
    clients.push(client);
    expect(await client.request("hello", { token })).toMatchObject({ mode: "dev", channel: "dev" });
  });

  it("lets the channel be set independently of the mode", async () => {
    await setup({ channel: "dev" });
    const client = await TestClient.open(server.port);
    clients.push(client);
    expect(await client.request("hello", { token })).toMatchObject({
      mode: "prod",
      channel: "dev",
    });
  });

  it("rejects a wrong token", async () => {
    await setup();
    const client = await TestClient.open(server.port);
    clients.push(client);
    await expect(client.request("hello", { token: "nope" })).rejects.toMatchObject({
      code: "unauthorized",
    });
    expect(await client.closed).toBe(1008);
  });

  it("closes a connection that never says hello", async () => {
    await setup({ helloTimeoutMs: 50 });
    const client = await TestClient.open(server.port);
    clients.push(client);
    expect(await client.closed).toBe(1008);
  });

  it("refuses the upgrade for a foreign or missing Origin", async () => {
    await setup();
    await expect(TestClient.open(server.port, "http://evil.example")).rejects.toThrow(/403/);
    await expect(TestClient.open(server.port, null)).rejects.toThrow(/403/);
  });

  it("persists the token so a restarted server accepts the same one", () => {
    const core = startCore({ dbPath: ":memory:", agents: singleAgent(fakeAgentAdapter()) });
    expect(loadOrCreateToken(core.db)).toBe(loadOrCreateToken(core.db));
    void core.close();
  });
});

describe("ws diagnostics (dev only)", () => {
  it("tells the client the mode in the hello result", async () => {
    await setup({ mode: "dev" });
    const client = await TestClient.open(server.port);
    clients.push(client);
    expect(await client.request("hello", { token })).toMatchObject({
      mode: "dev",
      diagnostics: true,
    });
  });

  it("can be enabled in prod", async () => {
    await setup({ diagnostics: true });
    const client = await TestClient.open(server.port);
    clients.push(client);
    expect(await client.request("hello", { token })).toMatchObject({
      mode: "prod",
      diagnostics: true,
    });
    expect(await client.request("getDiagnostics")).toMatchObject({ sessions: 0 });
  });

  it("is not available in prod", async () => {
    await setup();
    const client = await connect();
    await expect(client.request("getDiagnostics")).rejects.toMatchObject({ code: "not_found" });
  });

  it("reports process, session and queue state", async () => {
    await setup({ mode: "dev" });
    const client = await connect();
    const { threadId } = createThread(core);
    expect(await client.request("getDiagnostics")).toMatchObject({
      pid: process.pid,
      clients: 1,
      sessions: 0,
      runs: { starting: 0, running: 0, waiting: 0, longestStartedAt: null },
      terminals: 0,
      outbox: {
        pending: 0,
        running: 0,
        failed: 0,
        oldestPending: null,
        latestFailure: null,
      },
      agentProblems: [],
    });

    const command = messageCommand(threadId, "please write");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, (p) => runStatus(p, command.runId) === "waiting");
    const diagnostics = await client.request("getDiagnostics");
    expect(diagnostics.sessions).toBe(1);
    expect(diagnostics.runs).toMatchObject({ starting: 0, running: 0, waiting: 1 });
  });

  it("reports outbox details for stuck and failed effects", async () => {
    await setup({ mode: "dev" });
    const client = await connect();
    const { threadId } = createThread(core);
    core.db
      .prepare(
        `INSERT INTO effect_outbox
           (effect_id, command_id, thread_id, effect_type, payload_json, status, attempt_count,
            available_at, created_at, updated_at, last_error)
         VALUES (?, NULL, ?, ?, '{}', 'pending', 2, ?, ?, ?, ?)`,
      )
      .run(
        "pending-effect",
        threadId,
        "thread.cleanup",
        "2999-01-01T00:00:05.000Z",
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:03.000Z",
        "not yet",
      );
    core.db
      .prepare(
        `INSERT INTO effect_outbox
           (effect_id, command_id, thread_id, effect_type, payload_json, status, attempt_count,
            available_at, created_at, updated_at, last_error)
         VALUES (?, NULL, ?, ?, '{}', 'failed', 3, ?, ?, ?, ?)`,
      )
      .run(
        "failed-effect",
        threadId,
        "checkpoint.capture",
        "2026-01-01T00:00:05.000Z",
        "2026-01-01T00:00:01.000Z",
        "2026-01-01T00:00:04.000Z",
        "boom",
      );

    expect(await client.request("getDiagnostics")).toMatchObject({
      outbox: {
        pending: 1,
        failed: 1,
        oldestPending: {
          type: "thread.cleanup",
          threadId,
          attemptCount: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
          availableAt: "2999-01-01T00:00:05.000Z",
          lastError: "not yet",
        },
        latestFailure: {
          type: "checkpoint.capture",
          threadId,
          attemptCount: 3,
          updatedAt: "2026-01-01T00:00:04.000Z",
          lastError: "boom",
        },
      },
    });
  });

  it("reports enabled providers with warning or error status", async () => {
    const base = singleAgent(fakeAgentAdapter());
    const agents: ReturnType<typeof singleAgent> = (db) => {
      const registry = base(db);
      return {
        ...registry,
        list: () => {
          const list = registry.list();
          return {
            ...list,
            agents: list.agents.map((agent) => ({
              ...agent,
              status: "warning" as const,
              auth: "unauthenticated" as const,
              message: "sign in first",
            })),
          };
        },
      };
    };
    await setup({ mode: "dev", agents });
    const client = await connect();
    expect(await client.request("getDiagnostics")).toMatchObject({
      agentProblems: [
        {
          id: "acp",
          name: "acp",
          status: "warning",
          auth: "unauthenticated",
          message: "sign in first",
        },
      ],
    });
  });

  it("probes an agent: healthy", async () => {
    await setup();
    const client = await connect();
    const result = await client.request("probeAgent", { agentId: "acp" });
    expect(result).toMatchObject({ ok: true, error: null });
    expect(result.ms).toBeGreaterThanOrEqual(0);
    expect(core.sessions.count()).toBe(0);
  });

  it("probes an agent: broken, or unknown", async () => {
    await setup({ agents: singleAgent(fakeAgentAdapter("/definitely/not/an/agent", [])) });
    const client = await connect();
    expect(await client.request("probeAgent", { agentId: "acp" })).toMatchObject({
      ok: false,
      error: expect.any(String),
    });
    expect(await client.request("probeAgent", { agentId: "nope" })).toMatchObject({ ok: false });
  });
});

describe("ws attachments", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const part = (over: object) => ({
    uploadId: "up1",
    name: "a.png",
    mimeType: "image/png",
    offset: 0,
    data: PNG.toString("base64"),
    last: true,
    ...over,
  });

  it("uploads in chunks, reads the image back, and reports bad uploads", async () => {
    await setup();
    const client = await connect();
    expect(
      await client.request(
        "uploadAttachment",
        part({ data: PNG.subarray(0, 5).toString("base64"), last: false }),
      ),
    ).toBeNull();
    const saved = (await client.request(
      "uploadAttachment",
      part({ offset: 5, data: PNG.subarray(5).toString("base64") }),
    )) as { id: string; size: number };
    expect(saved.size).toBe(PNG.length);
    expect(await client.request("getAttachment", { attachmentId: saved.id })).toEqual({
      dataUrl: `data:image/png;base64,${PNG.toString("base64")}`,
    });
    expect(await client.request("getAttachment", { attachmentId: "nope" })).toEqual({
      dataUrl: null,
    });
    await expect(
      client.request("uploadAttachment", part({ uploadId: "up2", mimeType: "image/svg+xml" })),
    ).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("ws agent models", () => {
  it("reads the list on demand, hides and adds models, and keeps favorites", async () => {
    await setup();
    const client = await connect();
    expect(await client.request("getAgentModels", { agentId: "acp" })).toEqual({
      fetched: null,
      hidden: [],
      custom: [],
      favorites: [],
      order: [],
    });
    const fetched = await client.request("fetchAgentModels", { agentId: "acp" });
    expect(fetched.fetched?.models.map((model: { id: string }) => model.id)).toEqual([
      "fake-fast",
      "fake-smart",
    ]);
    const offered = async () =>
      (await client.request("listAgents")).agents.find(
        (agent: { id: string }) => agent.id === "acp",
      )!;
    expect((await offered()).models.map((model: { id: string }) => model.id)).toEqual([
      "fake-fast",
      "fake-smart",
    ]);

    const updated = await client.request("updateAgentModels", {
      agentId: "acp",
      hidden: ["fake-fast"],
      custom: [{ id: "mine", name: "Mine" }],
      order: ["mine", "fake-smart"],
    });
    expect(updated).toMatchObject({
      hidden: ["fake-fast"],
      custom: [{ id: "mine" }],
      order: ["mine", "fake-smart"],
    });
    await client.request("setModelFavorite", { agentId: "acp", modelId: "mine", favorite: true });
    const agent = await offered();
    expect(agent.models.map((model: { id: string }) => model.id)).toEqual(["mine", "fake-smart"]);
    expect(agent.favoriteModels).toEqual(["mine"]);

    await expect(
      client.request("updateAgentModels", { agentId: "acp", custom: [{ id: " ", name: "x" }] }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      client.request("updateAgentModels", { agentId: "nope", hidden: [] }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(client.request("fetchAgentModels", { agentId: "nope" })).rejects.toMatchObject({
      code: "rejected",
    });
    await expect(
      client.request("setAgentEnabled", { agentId: "nope", enabled: false }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("ws long thread history", () => {
  it("snapshots only the recent runs, pages older ones by run, and searches all of them", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    const now = new Date().toISOString();
    // 30 轮,每轮回复 10K 字:超过快照预算
    for (let index = 1; index <= 30; index++) {
      const runId = `run-${index}`;
      applyEvent(core.db, {
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: index,
          status: "completed",
          userItemId: `user-${index}`,
          stopRequested: false,
          startedAt: now,
          completedAt: now,
          error: null,
        },
      });
      for (const [offset, type, text] of [
        [0, "user_message", `question ${index}`],
        [1, "assistant_message", (index === 2 ? "needle " : "") + "x".repeat(10_000)],
      ] as const)
        applyEvent(core.db, {
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: `${type}-${index}`.replace("user_message", "user"),
            threadId,
            runId,
            ordinal: index * 2 + offset,
            type,
            status: "completed",
            text,
            tool: null,
            updatedAt: now,
          },
        });
    }
    const sub = await client.subscribe("subscribeThread", { threadId });
    const snapshot = await client.until(() => client.items(sub).find((i) => i.kind === "snapshot"));
    expect(snapshot.projection.runs).toHaveLength(30);
    expect(snapshot.olderRuns.length).toBeGreaterThan(0);
    expect(snapshot.olderRuns[0]).toMatchObject({
      runId: "run-1",
      lead: { id: "user-1", text: "question 1" },
    });
    const older: string[] = snapshot.olderRuns.map((digest: { runId: string }) => digest.runId);
    const page = await client.request("getThreadItems", { threadId, runIds: older.toReversed() });
    expect(page.runIds.length).toBeGreaterThan(0);
    expect(page.items.every((item: { runId: string }) => page.runIds.includes(item.runId))).toBe(
      true,
    );
    expect(await client.request("searchThread", { threadId, query: "NEEDLE" })).toEqual({
      hits: [{ itemId: "assistant_message-2", runId: "run-2", ordinal: 5, count: 1 }],
      truncated: false,
    });
  });
});

describe("ws worktree status and thread deletion", () => {
  it("reports the worktree status, or null for a thread without one", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    expect(await client.request("getWorktreeStatus", { threadId })).toBeNull();
    expect(await client.request("getWorktreeSetup", { threadId })).toBeNull();
    await expect(client.request("getWorktreeSetup", { threadId: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(client.request("getWorktreeStatus", { threadId: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("reports the git status of a thread, null when there is nothing to report", async () => {
    await setup();
    const client = await connect();
    await expect(client.request("getGitStatus", { threadId: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
    // 不是 Git 项目
    const plain = createThread(core);
    expect(await client.request("getGitStatus", { threadId: plain.threadId })).toBeNull();

    const repo = tempDir("ade-gs-repo-");
    const sh = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd: repo },
      );
    sh("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "i");
    const { threadId } = createThread(core, repo);
    writeFileSync(join(repo, "b.txt"), "new\n");
    expect(await client.request("getGitStatus", { threadId })).toMatchObject({
      branch: "main",
      baseAhead: null,
      counts: { untracked: 1 },
      files: [{ path: "b.txt", unstaged: "untracked" }],
    });

    // worktree 线程:还没建好时没有状态,建好后是它自己分支的状态
    const project = addProject(core.db, repo);
    const worktreeThread = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId: worktreeThread,
      projectId: project.id,
      title: "w",
      worktree: true,
    });
    expect(await client.request("getGitStatus", { threadId: worktreeThread })).toBeNull();
    await client.request("openTerminal", { threadId: worktreeThread, cols: 80, rows: 24 });
    const branch = loadProjection(core.db, worktreeThread)!.thread.worktree!.branch;
    expect(await client.request("getGitStatus", { threadId: worktreeThread })).toMatchObject({
      branch,
      baseAhead: 0,
      files: [],
    });
  });

  it("stages, commits, discards and describes changes through the git RPCs", async () => {
    const prompts: string[] = [];
    await setup({
      titleGenerator: () => ({
        generate: async () => null,
        ask: async ({ prompt }) => {
          prompts.push(prompt);
          return "```\nAdd b\n```";
        },
      }),
    });
    const client = await connect();
    const repo = tempDir("ade-gitrpc-repo-");
    const sh = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd: repo, encoding: "utf8" },
      ).trimEnd();
    sh("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "init");
    const { threadId } = createThread(core, repo);

    writeFileSync(join(repo, "b.txt"), "bee\n");
    writeFileSync(join(repo, "a.txt"), "zzz-unstaged\n");
    expect(
      (await client.request("getGitFileDiff", { threadId, path: "b.txt", kind: "untracked" }))
        .patch,
    ).toContain("+bee");

    await client.request("gitSetStaged", { threadId, paths: ["b.txt"], staged: true });
    expect(await client.request("getGitStatus", { threadId })).toMatchObject({
      files: [
        { path: "a.txt", staged: null, unstaged: "modified" },
        { path: "b.txt", staged: "added", unstaged: null },
      ],
    });
    expect(await client.request("generateCommitMessage", { threadId })).toEqual({
      message: "Add b",
    });
    expect(prompts[0]).toContain("bee");
    expect(prompts[0]).not.toContain("zzz-unstaged");

    expect(
      await client.request("gitCommit", { threadId, message: "Add b", stageAll: false }),
    ).toMatchObject({
      subject: "Add b",
    });
    await expect(
      client.request("gitApplyHunk", {
        threadId,
        path: "a.txt",
        kind: "unstaged",
        action: "stage",
        hunkIndex: 0,
        hunk: "@@ -7 +7 @@",
      }),
    ).rejects.toMatchObject({ code: "rejected", message: expect.stringContaining("changed") });
    await client.request("gitDiscard", { threadId, paths: ["a.txt"], scope: "all" });
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
    expect(await client.request("getGitStatus", { threadId })).toMatchObject({ files: [] });

    await expect(
      client.request("gitCommit", { threadId, message: "x", stageAll: true }),
    ).rejects.toMatchObject({ code: "rejected" });
    await expect(
      client.request("gitDiscard", { threadId, paths: ["../x"], scope: "all" }),
    ).rejects.toMatchObject({ code: "invalid" });
    const plain = createThread(core);
    await expect(
      client.request("gitSetStaged", { threadId: plain.threadId, staged: true }),
    ).rejects.toMatchObject({ code: "rejected" });
    await expect(
      client.request("gitSetStaged", { threadId: "nope", staged: true }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("syncs a branch with its remote and reports the pull request state", async () => {
    await setup();
    const client = await connect();
    const remote = tempDir("ade-sync-remote-");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main"], { cwd: remote });
    const repo = tempDir("ade-sync-repo-");
    const sh = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd: repo, encoding: "utf8" },
      ).trimEnd();
    sh("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "init");
    const { threadId } = createThread(core, repo);
    await expect(client.request("gitSync", { threadId, action: "push" })).rejects.toMatchObject({
      code: "rejected",
    });
    sh("remote", "add", "origin", remote);
    await client.request("gitSync", { threadId, action: "push" });
    expect(await client.request("getGitStatus", { threadId })).toMatchObject({
      remote: "origin",
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
    });
    await client.request("gitSync", { threadId, action: "fetch" });
    await expect(
      client.request("generatePullRequestText", { threadId, base: "main" }),
    ).rejects.toMatchObject({ code: "rejected" });
    const noGit = createThread(core);
    await expect(
      client.request("getPullRequest", { threadId: noGit.threadId }),
    ).rejects.toMatchObject({ code: "rejected" });
  });

  it("starts a thread in an existing worktree, verified against the disk", async () => {
    await setup();
    const client = await connect();
    const repo = tempDir("ade-reuse-repo-");
    const sh = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd: repo, encoding: "utf8" },
      ).trimEnd();
    sh("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "init");
    const project = addProject(core.db, repo);
    const owner = id("thread");
    const path = join(core.worktreeRoot, project.id.slice(0, 8), owner);
    await ensureWorktree(repo, owner, { path, branch: "feature/x" });

    const create = (reuseWorktree: string) => ({
      type: "thread.create",
      commandId: id("cmd"),
      threadId: id("thread"),
      projectId: project.id,
      title: "t",
      worktree: true,
      reuseWorktree,
      baseBranch: "main",
    });
    const ok = create(path);
    await dispatch(client, ok);
    expect(loadProjection(core.db, ok.threadId)!.thread.worktree).toEqual({
      path,
      branch: "feature/x",
      baseBranch: "main",
    });
    await expect(dispatch(client, create(join(path, "..", "gone")))).rejects.toMatchObject({
      code: "rejected",
    });
    const listed = await client.request("listWorktrees");
    expect(listed).toMatchObject([{ path, projectId: project.id, inUse: true }]);
  });

  it("creates a worktree thread from a chosen base branch and merges it back", async () => {
    await setup();
    const client = await connect();
    const repo = tempDir("ade-basebranch-repo-");
    const sh = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd, encoding: "utf8" },
      ).trimEnd();
    sh(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "init");
    sh(repo, "branch", "develop");
    const project = addProject(core.db, repo);

    expect(await client.request("listBranches", { projectId: project.id })).toEqual({
      current: "main",
      branches: [
        { name: "main", kind: "local" },
        { name: "develop", kind: "local" },
      ],
    });

    const threadId = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "w",
      worktree: true,
      baseBranch: "develop",
      branchName: "feature/ws",
      parallelGroup: "group-1",
    });
    const worktree = loadProjection(core.db, threadId)!.thread.worktree!;
    expect(worktree).toMatchObject({ branch: "feature/ws", baseBranch: "develop" });
    await client.request("openTerminal", { threadId, cols: 80, rows: 24 });
    expect(await client.request("getGitStatus", { threadId })).toMatchObject({
      branch: "feature/ws",
      base: "develop",
      baseAhead: 0,
      baseBehind: 0,
    });

    writeFileSync(join(worktree.path, "f.txt"), "f\n");
    sh(worktree.path, "add", "-A");
    sh(worktree.path, "commit", "-q", "-m", "feature");
    invalidateGitStatus(worktree.path); // 状态结果会共用 1 秒;提交是在界面之外做的
    expect(await client.request("getGitStatus", { threadId })).toMatchObject({ baseAhead: 1 });
    expect(loadProjection(core.db, threadId)!.thread.parallelGroup).toBe("group-1");
    expect(await client.request("getAttemptSummary", { threadId })).toEqual({
      stats: { files: 1, additions: 1, deletions: 0, commits: 1 },
      lastReply: null,
    });
    await expect(client.request("getAttemptSummary", { threadId: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
    // develop 没被任何目录检出:走临时 worktree
    const merged = await client.request("mergeWorktree", {
      threadId,
      strategy: "squash",
      message: "Add f",
      cleanup: true,
    });
    expect(merged.cleaned).toBe(true);
    expect(sh(repo, "show", "develop:f.txt")).toBe("f");
    expect(existsSync(worktree.path)).toBe(false);
    expect(sh(repo, "branch", "--list", "feature/ws")).toBe("");

    await expect(
      client.request("mergeWorktree", {
        threadId: createThread(core).threadId,
        strategy: "merge",
        cleanup: false,
      }),
    ).rejects.toMatchObject({ code: "rejected" });
    await expect(
      client.request("updateWorktreeFromBase", { threadId: createThread(core).threadId }),
    ).rejects.toMatchObject({ code: "rejected" });
    await expect(client.request("listBranches", { projectId: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("resolves a merge conflict and switches branches through the git RPCs", async () => {
    await setup();
    const client = await connect();
    const repo = tempDir("ade-conflictrpc-repo-");
    const sh = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd: repo, encoding: "utf8" },
      ).trimEnd();
    sh("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "init");
    sh("checkout", "-q", "-b", "feature");
    writeFileSync(join(repo, "a.txt"), "feature\n");
    sh("commit", "-q", "-am", "feature");
    sh("checkout", "-q", "main");
    writeFileSync(join(repo, "a.txt"), "main\n");
    sh("commit", "-q", "-am", "main");
    const { threadId } = createThread(core, repo);
    expect(
      await client.request("gitSwitchBranch", { threadId, branch: "feature", create: false }),
    ).toEqual({
      branch: "feature",
    });
    await client.request("gitSwitchBranch", { threadId, branch: "main", create: false });
    await client.request("gitSwitchBranch", {
      threadId,
      branch: "topic",
      create: true,
      from: "main",
    });
    await client.request("gitSwitchBranch", { threadId, branch: "main", create: false });
    expect(
      await client.request("gitDeleteBranch", { threadId, branch: "topic", force: false }),
    ).toMatchObject({
      deleted: true,
    });
    await expect(
      client.request("gitDeleteBranch", { threadId, branch: "main", force: false }),
    ).rejects.toMatchObject({ code: "rejected" });
    try {
      sh("merge", "feature");
    } catch {
      // 冲突
    }
    invalidateGitStatus(repo);
    expect(await client.request("getGitStatus", { threadId })).toMatchObject({
      operation: "merge",
      counts: { conflicted: 1 },
    });
    await expect(
      client.request("gitOperation", { threadId, action: "continue" }),
    ).rejects.toMatchObject({
      code: "rejected",
    });
    await client.request("gitResolveConflict", { threadId, path: "a.txt", side: "theirs" });
    expect(await client.request("gitOperation", { threadId, action: "continue" })).toEqual({
      done: true,
    });
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("feature\n");
    const log = await client.request("getGitLog", { threadId, limit: 2, skip: 0 });
    expect(log.commits).toHaveLength(2);
    expect(log.hasMore).toBe(true);
    expect(
      (await client.request("getGitCommit", { threadId, sha: log.commits[0]!.sha })).message,
    ).toContain("Merge");
    expect((await client.request("getGitBlame", { threadId, path: "a.txt" })).lines).toHaveLength(
      1,
    );
    await expect(
      client.request("getGitCommit", { threadId, sha: "nothex!" }),
    ).rejects.toMatchObject({
      code: "invalid",
    });
    const worktreeThread = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId: worktreeThread,
      projectId: loadProjection(core.db, threadId)!.thread.projectId,
      title: "w",
      worktree: true,
    });
    await client.request("openTerminal", { threadId: worktreeThread, cols: 80, rows: 24 });
    await expect(
      client.request("gitSwitchBranch", {
        threadId: worktreeThread,
        branch: "main",
        create: false,
      }),
    ).rejects.toMatchObject({ code: "rejected" });
  });

  it("copies configured files into a new worktree and can rerun the setup", async () => {
    await setup();
    const client = await connect();
    const repo = tempDir("ade-setup-repo-");
    const sh = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd: repo, encoding: "utf8" },
      ).trimEnd();
    sh("init", "-q", "-b", "main");
    writeFileSync(join(repo, ".gitignore"), ".env\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "init");
    writeFileSync(join(repo, ".env"), "SECRET=1\n");
    const project = addProject(core.db, repo);
    updateProject(core.db, {
      projectId: project.id,
      worktreeCopy: ".env\nmissing.txt",
      worktreeSetup: 'echo "$ZULV_PORT" > port.txt',
    });
    const threadId = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "w",
      worktree: true,
    });
    const worktree = loadProjection(core.db, threadId)!.thread.worktree!;
    await client.request("openTerminal", { threadId, cols: 80, rows: 24 });
    expect(readFileSync(join(worktree.path, ".env"), "utf8")).toBe("SECRET=1\n");
    const port = readFileSync(join(worktree.path, "port.txt"), "utf8").trim();
    expect(Number(port)).toBeGreaterThanOrEqual(30000);

    rmSync(join(worktree.path, "port.txt"));
    expect(await client.request("rerunWorktreeSetup", { threadId })).toEqual({
      ran: true,
      ok: true,
      tail: "",
    });
    expect(readFileSync(join(worktree.path, "port.txt"), "utf8").trim()).toBe(port);

    updateProject(core.db, { projectId: project.id, worktreeSetup: "echo boom >&2; exit 2" });
    expect(await client.request("rerunWorktreeSetup", { threadId })).toMatchObject({
      ran: true,
      ok: false,
      tail: expect.stringContaining("boom"),
    });
    await expect(
      client.request("rerunWorktreeSetup", { threadId: createThread(core).threadId }),
    ).rejects.toMatchObject({ code: "rejected" });
  });

  it("diffs the working trees of two attempts against each other", async () => {
    await setup();
    const client = await connect();
    const repo = tempDir("ade-attempts-repo-");
    const sh = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd, encoding: "utf8" },
      ).trimEnd();
    sh(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "init");
    const project = addProject(core.db, repo);
    let counter = 0;
    const make = async () => {
      const threadId = id("thread");
      core.sink.dispatch({
        type: "thread.create",
        commandId: id("cmd"),
        threadId,
        projectId: project.id,
        title: "w",
        worktree: true,
        // 测试里的线程 id 很短,默认分支名(取前 8 位)会撞
        branchName: `attempt-${(counter += 1)}`,
        parallelGroup: "g",
      });
      await client.request("openTerminal", { threadId, cols: 80, rows: 24 });
      return { threadId, path: loadProjection(core.db, threadId)!.thread.worktree!.path };
    };
    const first = await make();
    const second = await make();
    writeFileSync(join(first.path, "a.txt"), "first\n");
    writeFileSync(join(second.path, "a.txt"), "second\n");
    writeFileSync(join(second.path, "extra.txt"), "x\n");

    const diff = await client.request("getAttemptsDiff", {
      threadId: first.threadId,
      otherThreadId: second.threadId,
    });
    expect(diff.patch).toContain("-first");
    expect(diff.patch).toContain("+second");
    expect(diff.patch).toContain("extra.txt");
    expect(sh(repo, "for-each-ref", "refs/ade/tmp")).toBe("");

    await expect(
      client.request("getAttemptsDiff", {
        threadId: first.threadId,
        otherThreadId: createThread(core).threadId,
      }),
    ).rejects.toMatchObject({ code: "rejected" });
    await expect(
      client.request("getAttemptsDiff", { threadId: first.threadId, otherThreadId: "nope" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("says commit messages are unavailable without a title generator", async () => {
    await setup();
    const client = await connect();
    const repo = tempDir("ade-gitrpc-repo-");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const { threadId } = createThread(core, repo);
    await expect(client.request("generateCommitMessage", { threadId })).rejects.toMatchObject({
      code: "rejected",
    });
  });

  it("tells subscribers about a deleted thread, in the shell list and the thread stream", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    const shellSub = await client.subscribe("subscribeShell", {});
    const threadSub = await client.subscribe("subscribeThread", { threadId });

    await dispatch(client, {
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });

    const deleted = (sub: number) =>
      client.until(() =>
        client.items(sub).find((i) => i.kind === "event" && i.event.type === "thread.deleted"),
      );
    await Promise.all([deleted(shellSub), deleted(threadSub)]);
    await expect(client.subscribe("subscribeThread", { threadId })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("replays the deletion to a shell client that reconnects with a cursor", async () => {
    await setup();
    const a = await connect();
    const { threadId } = createThread(core);
    const subA = await a.subscribe("subscribeShell", {});
    const cursor = Math.max(...a.items(subA).map((i) => i.snapshotSequence ?? 0));
    a.close();
    await a.closed;
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });

    const b = await connect();
    const subB = await b.subscribe("subscribeShell", { afterSequence: cursor });

    expect(b.items(subB).some((i) => i.kind === "event" && i.event.type === "thread.deleted")).toBe(
      true,
    );
  });
});

describe("ws terminals", () => {
  const output = (client: TestClient, sub: number) =>
    client
      .items(sub)
      .map((i) => (i.kind === "exit" ? "" : i.data))
      .join("");

  it("opens a terminal in the thread's directory and streams input and output", async () => {
    await setup();
    const client = await connect();
    const { threadId, cwd } = createThread(core);

    const info = await client.request("openTerminal", { threadId, cols: 100, rows: 30 });
    expect(info).toMatchObject({ cols: 100, rows: 30, exited: null });
    const sub = await client.subscribe("subscribeTerminal", { threadId });
    expect(client.items(sub)[0]).toMatchObject({ kind: "snapshot" });

    await client.request("terminalInput", { threadId, data: "pwd; stty size\n" });
    await client.until(() => output(client, sub).includes("30 100"));
    expect(output(client, sub)).toContain(cwd);

    await client.request("terminalResize", { threadId, cols: 90, rows: 20 });
    await client.request("terminalInput", { threadId, data: "stty size\n" });
    await client.until(() => output(client, sub).includes("20 90"));
  });

  it("lets a new connection pick up where the screen is, and resume from an offset", async () => {
    await setup();
    const a = await connect();
    const { threadId } = createThread(core);
    await a.request("openTerminal", { threadId, cols: 80, rows: 24 });
    const subA = await a.subscribe("subscribeTerminal", { threadId });
    await a.request("terminalInput", { threadId, data: "echo persisted-line\n" });
    await a.until(() => output(a, subA).includes("persisted-line"));
    a.close();
    await a.closed;

    const b = await connect();
    expect((await b.request("openTerminal", { threadId, cols: 80, rows: 24 })).pid).toBe(
      core.terminals.get(threadId)!.pid,
    );
    const subB = await b.subscribe("subscribeTerminal", { threadId });

    expect(b.items(subB)[0]).toMatchObject({ kind: "snapshot" });
    expect(output(b, subB)).toContain("persisted-line");
  });

  it("reports the exit and rejects closing/unknown terminals sensibly", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    await expect(client.subscribe("subscribeTerminal", { threadId })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      client.request("openTerminal", { threadId: "nope", cols: 80, rows: 24 }),
    ).rejects.toMatchObject({ code: "not_found" });

    await client.request("openTerminal", { threadId, cols: 80, rows: 24 });
    const sub = await client.subscribe("subscribeTerminal", { threadId });
    await client.request("terminalInput", { threadId, data: "exit 4\n" });
    await client.until(() => client.items(sub).find((i) => i.kind === "exit"));
    expect(client.items(sub).find((i) => i.kind === "exit")).toMatchObject({ exitCode: 4 });
  });

  it("closes the terminal on request", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    await client.request("openTerminal", { threadId, cols: 80, rows: 24 });
    expect(core.terminals.count()).toBe(1);

    await client.request("closeTerminal", { threadId });

    expect(core.terminals.get(threadId)).toBeNull();
  });

  it("rejects absurd sizes and oversized input", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    client.sendRaw(
      JSON.stringify({ id: 99, method: "openTerminal", params: { threadId, cols: 0, rows: 24 } }),
    );
    await client.until(() =>
      client.frames.find((f) => f.id === null && f.error?.code === "invalid"),
    );
    await client.request("openTerminal", { threadId, cols: 80, rows: 24 });
    await expect(
      client.request("terminalInput", { threadId, data: "x".repeat(70_000) }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("opens a worktree thread's terminal inside its worktree, creating it first", async () => {
    await setup();
    const client = await connect();
    const repo = tempDir("ade-term-repo-");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    writeFileSync(join(repo, "a.txt"), "one\n");
    execFileSync("git", ["add", "-A"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "i"], {
      cwd: repo,
    });
    const project = addProject(core.db, repo);
    const threadId = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
      worktree: true,
    });
    const worktree = loadProjection(core.db, threadId)!.thread.worktree!;
    expect(existsSync(worktree.path)).toBe(false);

    await client.request("openTerminal", { threadId, cols: 80, rows: 24 });
    const sub = await client.subscribe("subscribeTerminal", { threadId });
    await client.request("terminalInput", {
      threadId,
      data: "pwd; git rev-parse --abbrev-ref HEAD\n",
    });
    await client.until(() => output(client, sub).includes(worktree.branch));

    expect(output(client, sub)).toContain(worktree.path);
  });

  it("kills the terminal when its thread is deleted", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    const info = await client.request("openTerminal", { threadId, cols: 80, rows: 24 });

    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    const deadline = Date.now() + 8000;
    while (core.terminals.get(threadId) !== null && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 20));

    expect(core.terminals.get(threadId)).toBeNull();
    const alive = () => {
      try {
        process.kill(info.pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(alive()).toBe(false);
  });
});

describe("ws rpc", () => {
  it("adds and lists projects, and rejects bad paths", async () => {
    await setup();
    const client = await connect();
    const dir = tempDir();
    const project = await client.request("addProject", { path: dir });
    expect(project).toMatchObject({ rootPath: dir, isGit: false });
    expect(await client.request("addProject", { path: dir })).toEqual(project);
    expect(await client.request("listProjects")).toEqual([project]);
    await expect(
      client.request("addProject", { path: "/definitely/missing" }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("removes a project with its threads and pushes the new project list to shell subscribers", async () => {
    await setup();
    const admin = await connect();
    const watcher = await connect();
    const sub = await watcher.subscribe("subscribeShell", {});
    const project = await admin.request("addProject", { path: tempDir() });
    const projectsItem = (has: boolean) =>
      watcher.until(() =>
        watcher
          .items(sub)
          .find(
            (i) =>
              i.kind === "projects" &&
              i.projects.some((p: { id: string }) => p.id === project.id) === has,
          ),
      );
    await projectsItem(true);
    const threadId = id("thread");
    await dispatch(admin, {
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
    });

    expect(
      await admin.request("removeProject", { projectId: project.id, discardWorktrees: true }),
    ).toEqual({});

    await projectsItem(false);
    await watcher.until(() =>
      watcher.items(sub).find((i) => i.kind === "event" && i.event.type === "thread.deleted"),
    );
    expect(await admin.request("listProjects")).toEqual([]);
    await expect(
      admin.request("removeProject", { projectId: project.id, discardWorktrees: true }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("sets, serves and clears a project's icon, and rejects an unusable one", async () => {
    await setup();
    const client = await connect();
    const dir = tempDir();
    writeFileSync(join(dir, "mine.png"), "png");
    const { id: projectId } = await client.request("addProject", { path: dir });
    expect(await client.request("getProjectIcon", { projectId })).toEqual({ dataUrl: null });

    await expect(
      client.request("updateProject", { projectId, iconPath: "nope.png" }),
    ).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("Not a usable icon"),
    });

    const updated = await client.request("updateProject", { projectId, iconPath: "mine.png" });
    expect(updated.iconPath).toBe("mine.png");
    expect(await client.request("listProjects")).toMatchObject([{ iconPath: "mine.png" }]);
    expect((await client.request("getProjectIcon", { projectId })).dataUrl).toMatch(
      /^data:image\/png;base64,/,
    );

    const cleared = await client.request("updateProject", { projectId, iconPath: "" });
    expect(cleared.iconPath).toBeUndefined();
    expect(await client.request("getProjectIcon", { projectId })).toEqual({ dataUrl: null });
  });

  it("settles and unsettles a conversation, and a new message brings it back", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    const settledAt = () => loadProjection(core.db, threadId)?.thread.settledAt;
    await dispatch(client, { type: "thread.settle", commandId: id("c"), threadId });
    expect(settledAt()).toEqual(expect.any(String));
    await dispatch(client, { type: "thread.unsettle", commandId: id("c"), threadId });
    expect(settledAt()).toBeUndefined();
    expect(loadProjection(core.db, threadId)?.thread.unsettledAt).toEqual(expect.any(String));

    await dispatch(client, { type: "thread.settle", commandId: id("c"), threadId });
    await dispatch(client, messageCommand(threadId, "back"));
    expect(settledAt()).toBeUndefined();
  });

  it("reads and updates the server settings", async () => {
    await setup();
    const client = await connect();
    expect(await client.request("getServerSettings")).toEqual({
      autoSettleDays: 7,
      worktreeCleanupDays: 0,
      responseStreaming: "realtime",
      autoCompactPercent: 85,
      browserAgent: "local",
      promptSuggestions: true,
    });
    expect(await client.request("updateServerSettings", { autoSettleDays: 14 })).toEqual({
      autoSettleDays: 14,
      worktreeCleanupDays: 0,
      responseStreaming: "realtime",
      autoCompactPercent: 85,
      browserAgent: "local",
      promptSuggestions: true,
    });
    expect(
      await client.request("updateServerSettings", { responseStreaming: "paragraph" }),
    ).toEqual({
      autoSettleDays: 14,
      worktreeCleanupDays: 0,
      responseStreaming: "paragraph",
      autoCompactPercent: 85,
      browserAgent: "local",
      promptSuggestions: true,
    });
    expect(await client.request("updateServerSettings", { autoCompactPercent: 90 })).toEqual({
      autoSettleDays: 14,
      worktreeCleanupDays: 0,
      responseStreaming: "paragraph",
      autoCompactPercent: 90,
      browserAgent: "local",
      promptSuggestions: true,
    });
    expect(await client.request("getServerSettings")).toEqual({
      autoSettleDays: 14,
      worktreeCleanupDays: 0,
      responseStreaming: "paragraph",
      autoCompactPercent: 90,
      browserAgent: "local",
      promptSuggestions: true,
    });
    expect(await client.request("updateServerSettings", { browserAgent: "off" })).toMatchObject({
      browserAgent: "off",
    });
    expect(
      await client.request("updateServerSettings", { promptSuggestions: false }),
    ).toMatchObject({ promptSuggestions: false });
    expect(await client.request("updateServerSettings", { worktreeCleanupDays: 7 })).toMatchObject({
      worktreeCleanupDays: 7,
    });
  });

  it("lists directories for the project picker", async () => {
    await setup();
    const client = await connect();
    const dir = tempDir();
    mkdirSync(join(dir, "sub"));
    const listing = await client.request("listDirectory", { path: dir });
    expect(listing).toMatchObject({ path: dir, entries: [{ name: "sub", isGit: false }] });
    expect((await client.request("listDirectory", {})).path).toBe(realpathSync(homedir()));
    await expect(
      client.request("listDirectory", { path: join(dir, "nope") }),
    ).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("Not a directory"),
    });
    const added = await client.request("addProject", { path: "~" });
    expect(added.rootPath).toBe(realpathSync(homedir()));
  });

  it("opens the scratch project idempotently; its threads get their own folder on first run", async () => {
    await setup();
    const client = await connect();
    const project = await client.request("openScratchProject");
    expect(project).toMatchObject({ id: SCRATCH_PROJECT_ID, isGit: false });
    expect(existsSync(project.rootPath)).toBe(true);
    expect(await client.request("openScratchProject")).toEqual(project);
    expect(await client.request("listProjects")).toEqual([project]);

    const threadId = id("thread");
    await dispatch(client, {
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
    });
    const { cwd } = loadProjection(core.db, threadId)!.thread;
    expect(cwd.startsWith(`${project.rootPath}/`)).toBe(true);
    expect(existsSync(cwd)).toBe(false);
    await dispatch(client, messageCommand(threadId, "hello"));
    const done = await waitForProjection(core, threadId, ended);
    expect(done.runs[0]?.status).toBe("completed");
    expect(existsSync(cwd)).toBe(true);
    await expect(
      dispatch(client, {
        type: "thread.create",
        commandId: id("cmd"),
        threadId: id("thread"),
        projectId: project.id,
        title: "t",
        worktree: true,
      }),
    ).rejects.toMatchObject({ code: "rejected" });
  });

  it("answers invalid frames and rejected commands without dropping the connection", async () => {
    await setup();
    const client = await connect();
    client.sendRaw("not json");
    await client.until(() =>
      client.frames.find((f) => f.id === null && f.error?.code === "invalid"),
    );
    await expect(
      dispatch(client, {
        type: "message.dispatch",
        commandId: "c",
        threadId: "nope",
        runId: "r",
        itemId: "i",
        text: "x",
      }),
    ).rejects.toMatchObject({ code: "rejected", message: "Unknown thread." });
    expect(await client.request("listProjects")).toEqual([]);
  });

  it("returns the same sequence when a command is retried with the same commandId", async () => {
    await setup();
    const client = await connect();
    const project = await client.request("addProject", { path: tempDir() });
    const command = {
      type: "thread.create",
      commandId: id("cmd"),
      threadId: id("thread"),
      projectId: project.id,
      title: "t",
    };
    const first = await dispatch(client, command);
    expect(await dispatch(client, command)).toEqual(first);
  });

  it("reports a missing diff as not_found", async () => {
    await setup();
    const client = await connect();
    await expect(
      client.request("getTurnDiff", { threadId: "t", runId: "r" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("ws subscriptions", () => {
  it("sends a snapshot followed by strictly increasing events", async () => {
    await setup();
    const client = await connect();
    const { threadId } = createThread(core);
    const sub = await client.subscribe("subscribeThread", { threadId });
    const command = messageCommand(threadId, "hello world");
    await dispatch(client, command);

    await client.until(() =>
      client
        .items(sub)
        .find(
          (i) =>
            i.kind === "event" &&
            i.event.type === "run.updated" &&
            i.event.payload.status === "completed",
        ),
    );

    const items = client.items(sub);
    expect(items[0]).toMatchObject({ kind: "snapshot" });
    const sequences = seqs(items);
    expect(sequences.length).toBeGreaterThan(3);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    expect(new Set(sequences).size).toBe(sequences.length);
    expect(sequences[0]).toBeGreaterThan(items[0].snapshotSequence);
  });

  it("resumes from a cursor without a snapshot or duplicates", async () => {
    await setup();
    const { threadId } = createThread(core);
    const a = await connect();
    const subA = await a.subscribe("subscribeThread", { threadId });
    await dispatch(a, messageCommand(threadId, "first"));
    await waitForProjection(core, threadId, ended);
    await a.until(() =>
      a.items(subA).find((i) => i.kind === "event" && i.event.payload.status === "completed"),
    );
    const cursor = seqs(a.items(subA)).at(-1)!;
    a.close();
    await a.closed;

    core.sink.dispatch(messageCommand(threadId, "second"));
    await waitForProjection(core, threadId, (p) => ended(p) && p.runs.length === 2);

    const b = await connect();
    const subB = await b.subscribe("subscribeThread", { threadId, afterSequence: cursor });
    const items = b.items(subB);
    expect(items.some((i) => i.kind === "snapshot")).toBe(false);
    const sequences = seqs(items);
    expect(sequences.length).toBeGreaterThan(0);
    expect(Math.min(...sequences)).toBeGreaterThan(cursor);
    expect(new Set(sequences).size).toBe(sequences.length);
    expect(items.at(-1)).toMatchObject({
      event: { type: "run.updated", payload: { status: "completed" } },
    });
  });

  it("falls back to a snapshot for a cursor ahead of the server", async () => {
    await setup();
    const { threadId } = createThread(core);
    const client = await connect();
    const sub = await client.subscribe("subscribeThread", { threadId, afterSequence: 999_999 });
    expect(client.items(sub)[0]).toMatchObject({ kind: "snapshot" });
  });

  it("falls back to a snapshot when the cursor is older than the pruned window", async () => {
    await setup();
    const { threadId } = createThread(core);
    core.db.prepare("UPDATE meta SET value = '1000' WHERE key = 'pruned_through'").run();
    const client = await connect();
    const sub = await client.subscribe("subscribeThread", { threadId, afterSequence: 0 });
    expect(client.items(sub)[0]).toMatchObject({ kind: "snapshot" });
  });

  it("fails to subscribe to an unknown thread", async () => {
    await setup();
    const client = await connect();
    await expect(client.subscribe("subscribeThread", { threadId: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("delivers the same event sequence to two clients", async () => {
    await setup();
    const { threadId } = createThread(core);
    const a = await connect();
    const b = await connect();
    const subA = await a.subscribe("subscribeThread", { threadId });
    const subB = await b.subscribe("subscribeThread", { threadId });
    await dispatch(a, messageCommand(threadId, "hello"));
    const done = (c: TestClient, sub: number) =>
      c.until(() =>
        c.items(sub).find((i) => i.kind === "event" && i.event.payload.status === "completed"),
      );
    await Promise.all([done(a, subA), done(b, subB)]);
    expect(seqs(a.items(subA))).toEqual(seqs(b.items(subB)));
  });

  it("streams shell updates and snapshots the project/thread list", async () => {
    await setup();
    const client = await connect();
    const project = await client.request("addProject", { path: tempDir() });
    const sub = await client.subscribe("subscribeShell", {});
    expect(client.items(sub)[0]).toMatchObject({
      kind: "snapshot",
      shell: { projects: [project], threads: [] },
    });

    const threadId = id("thread");
    await dispatch(client, {
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
    });
    await dispatch(client, messageCommand(threadId, "hi"));
    await client.until(() =>
      client
        .items(sub)
        .find(
          (i) =>
            i.kind === "event" &&
            i.event.type === "run.updated" &&
            i.event.payload.status === "completed",
        ),
    );
    const types = client
      .items(sub)
      .filter((i) => i.kind === "event")
      .map((i) => i.event.type);
    expect(types).toContain("thread.created");
    expect(types).toContain("run.created");
    expect(types).not.toContain("turn-item.updated");
  });

  it("stops delivering after unsubscribe", async () => {
    await setup();
    const { threadId } = createThread(core);
    const client = await connect();
    const sub = await client.subscribe("subscribeThread", { threadId });
    await client.request("unsubscribe", { sub });
    const before = client.items(sub).length;
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, ended);
    await client.request("listProjects");
    expect(client.items(sub).length).toBe(before);
  });

  it("closes a connection whose send buffer overflows", async () => {
    await setup({ maxBufferedBytes: 0 });
    const { threadId } = createThread(core);
    const client = await connect();
    await client.subscribe("subscribeThread", { threadId }).catch(() => {});
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await Promise.race([client.closed, waitForProjection(core, threadId, ended)]);
    expect([1013, null]).toContain(client.closeCode);
  });
});

describe("slash commands", () => {
  const commands = [
    { name: "showcase", description: "Demo the timeline" },
    { name: "review", description: "Review the changes", input: { hint: "focus" } },
  ];

  it("reads them with a throwaway session in the project, then reuses the recent list", async () => {
    await setup({
      agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--commands"])),
    });
    const client = await connect();
    const { project } = createThread(core);
    const params = { agentId: "acp", projectId: project.id };

    expect(await client.request("listSlashCommands", params)).toEqual(commands);
    const saved = getSlashCommands(core.db, "acp", project.id);
    expect(saved?.commands).toEqual(commands);
    expect(await client.request("listSlashCommands", params)).toEqual(commands);
    expect(getSlashCommands(core.db, "acp", project.id)?.checkedAt).toBe(saved?.checkedAt);

    // 过期了就重读
    saveSlashCommands(core.db, "acp", project.id, [], "2000-01-01T00:00:00.000Z");
    expect(await client.request("listSlashCommands", params)).toEqual(commands);
  });

  it("uses the open session's commands for its thread", async () => {
    await setup({
      agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--commands"])),
    });
    const client = await connect();
    const { threadId, project } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, ended);
    saveSlashCommands(core.db, "acp", project.id, [], "2000-01-01T00:00:00.000Z");

    expect(
      await client.request("listSlashCommands", {
        agentId: "acp",
        projectId: project.id,
        threadId,
      }),
    ).toEqual(commands);
  });

  it("falls back to the last list when the agent cannot be read", async () => {
    await setup({
      agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--auth-required"])),
    });
    const client = await connect();
    const { project } = createThread(core);
    const params = { agentId: "acp", projectId: project.id };

    expect(await client.request("listSlashCommands", params)).toEqual([]);
    saveSlashCommands(core.db, "acp", project.id, [{ name: "old" }], "2000-01-01T00:00:00.000Z");
    expect(await client.request("listSlashCommands", params)).toEqual([{ name: "old" }]);
  });
});

describe("workspace files", () => {
  it("searches the thread's directory, and has nothing to search for a scratch draft", async () => {
    await setup();
    const client = await connect();
    const { threadId, project, cwd } = createThread(core);
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "src", "app.ts"), "x");

    expect(
      await client.request("searchWorkspaceFiles", {
        projectId: project.id,
        threadId,
        query: "app",
      }),
    ).toEqual({ entries: [{ path: "src/app.ts", kind: "file" }], truncated: false });
    expect(
      await client.request("searchWorkspaceFiles", { projectId: project.id, query: "" }),
    ).toEqual({ entries: [{ path: "src", kind: "directory" }], truncated: false });
    expect(
      await client.request("searchWorkspaceFiles", { projectId: SCRATCH_PROJECT_ID, query: "" }),
    ).toEqual({ entries: [], truncated: false });
  });

  it("lists one directory level of the thread's directory", async () => {
    await setup();
    const client = await connect();
    const { threadId, project, cwd } = createThread(core);
    mkdirSync(join(cwd, "src", "deep"), { recursive: true });
    writeFileSync(join(cwd, "src", "app.ts"), "x");
    writeFileSync(join(cwd, "src", "deep", "inner.ts"), "x");
    writeFileSync(join(cwd, "readme.md"), "x");
    const list = (path: string, refresh?: boolean) =>
      client.request("listWorkspaceDirectory", {
        projectId: project.id,
        threadId,
        path,
        ...(refresh === undefined ? {} : { refresh }),
      });

    expect(await list("")).toEqual({
      entries: [
        { path: "src", kind: "directory" },
        { path: "readme.md", kind: "file" },
      ],
      truncated: false,
    });
    expect(await list("src")).toEqual({
      entries: [
        { path: "src/deep", kind: "directory" },
        { path: "src/app.ts", kind: "file" },
      ],
      truncated: false,
    });
    writeFileSync(join(cwd, "src", "later.ts"), "x");
    const paths = async (path: string, refresh?: boolean) =>
      ((await list(path, refresh)).entries as Array<{ path: string }>).map((entry) => entry.path);
    expect(await paths("src")).not.toContain("src/later.ts");
    expect(await paths("src", true)).toContain("src/later.ts");
    expect(
      await client.request("listWorkspaceDirectory", {
        projectId: SCRATCH_PROJECT_ID,
        path: "",
      }),
    ).toEqual({ entries: [], truncated: false });
  });
});

describe("ws ports", () => {
  it.skipIf(process.platform === "win32")(
    "finds the port a terminal's child process listens on, with the path it printed",
    async () => {
      await setup();
      const client = await connect();
      const { threadId } = createThread(core);
      await client.request("openTerminal", { threadId, cols: 200, rows: 24 });
      const sub = await client.subscribe("subscribePorts", { threadId });
      // 第一次查完推一份,还没有服务时是空列表
      await client.until(() => client.items(sub)[0]);
      expect(client.items(sub)[0]).toEqual({ kind: "ports", ports: [] });
      const script =
        "require('http').createServer((q,r)=>r.end('ok')).listen(0,'127.0.0.1',function(){console.log('ready http://127.0.0.1:'+this.address().port+'/app')})";
      await client.request("terminalInput", {
        threadId,
        data: `'${process.execPath}' -e "${script}"\n`,
      });
      const ports = await client.until(() => {
        const latest = client.items(sub).at(-1)?.ports as
          | Array<{ port: number; pid: number | null; url: string }>
          | undefined;
        return latest !== undefined && latest.length > 0 ? latest : undefined;
      }, 15_000);
      expect(ports).toHaveLength(1);
      expect(ports[0]!.url).toBe(`http://127.0.0.1:${ports[0]!.port}/app`);
      expect(ports[0]!.pid).toEqual(expect.any(Number));
      await client.request("closeTerminal", { threadId });
    },
    20_000,
  );
});
