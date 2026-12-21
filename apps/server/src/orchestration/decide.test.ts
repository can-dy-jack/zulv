import type { Run, ThreadProjection } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { SCRATCH_PROJECT_ID } from "@zulv/contracts";
import { autoCompactionAfter, decide, promoteNextQueued } from "./decide.ts";

const worktreeRoot = "/wt";
const now = "2026-01-01T00:00:00.000Z";
const project = { id: "p", name: "p", rootPath: "/work", isGit: false };
const run = (overrides: Partial<Run> = {}): Run => ({
  id: "r1",
  threadId: "t",
  ordinal: 1,
  status: "running",
  userItemId: "i1",
  stopRequested: false,
  startedAt: now,
  completedAt: null,
  error: null,
  ...overrides,
});
const state = (runs: Run[] = []): ThreadProjection => ({
  thread: { id: "t", projectId: "p", title: "t", cwd: "/work", createdAt: now, updatedAt: now },
  runs,
  turnItems: [],
  runtimeRequests: [],
  checkpoints: [],
});
const message = {
  type: "message.dispatch",
  commandId: "c",
  threadId: "t",
  runId: "r2",
  itemId: "i2",
  text: "hi",
} as const;

describe("decide", () => {
  it("records the agent on the thread, and rejects an unknown one", () => {
    const create = {
      type: "thread.create",
      commandId: "c",
      threadId: "t",
      projectId: "p",
      title: "x",
    } as const;
    const ok = decide(null, create, { now, project, worktreeRoot, agentId: "pi" });
    expect(ok.ok && ok.events[0]).toMatchObject({ payload: { agentId: "pi" } });
    expect(decide(null, create, { now, project, worktreeRoot, agentId: null })).toEqual({
      ok: false,
      error: "Unknown agent.",
    });
  });

  it("records the model on the thread, and rejects a blank one", () => {
    const create = {
      type: "thread.create",
      commandId: "c",
      threadId: "t",
      projectId: "p",
      title: "x",
    } as const;
    const ok = decide(
      null,
      { ...create, modelId: " opencode/big-pickle " },
      { now, project, worktreeRoot },
    );
    expect(ok.ok && ok.events[0]).toMatchObject({ payload: { modelId: "opencode/big-pickle" } });
    expect(decide(null, { ...create, modelId: "  " }, { now, project, worktreeRoot })).toEqual({
      ok: false,
      error: "Invalid model.",
    });
  });

  it("changes the model of an existing thread, and is a no-op for the same one", () => {
    const state = {
      thread: { id: "t", projectId: "p", title: "x", cwd: "/work", createdAt: now, updatedAt: now },
      runs: [],
      turnItems: [],
      runtimeRequests: [],
      checkpoints: [],
    };
    const set = (modelId: string) =>
      ({ type: "thread.setModel", commandId: "c", threadId: "t", modelId }) as const;
    const changed = decide(state, set(" m2 "), { now, project, worktreeRoot });
    expect(changed.ok && changed.events).toMatchObject([
      { type: "thread.modelChanged", payload: { id: "t", modelId: "m2" } },
    ]);
    const next = { ...state, thread: { ...state.thread, modelId: "m2" } };
    expect(decide(next, set("m2"), { now, project, worktreeRoot })).toMatchObject({
      ok: true,
      events: [],
    });
    expect(decide(state, set(" "), { now, project, worktreeRoot })).toMatchObject({ ok: false });
    expect(decide(null, set("m2"), { now, project, worktreeRoot })).toMatchObject({ ok: false });
  });

  it("changes the thinking level, clears it with null, and is a no-op for the same one", () => {
    const state = {
      thread: { id: "t", projectId: "p", title: "x", cwd: "/work", createdAt: now, updatedAt: now },
      runs: [],
      turnItems: [],
      runtimeRequests: [],
      checkpoints: [],
    };
    const set = (thinkingLevel: string | null) =>
      ({ type: "thread.setThinkingLevel", commandId: "c", threadId: "t", thinkingLevel }) as const;
    const ctx = { now, project, worktreeRoot };
    const changed = decide(state, set(" high "), ctx);
    expect(changed.ok && changed.events).toMatchObject([
      { type: "thread.thinkingLevelChanged", payload: { id: "t", thinkingLevel: "high" } },
    ]);
    const next = { ...state, thread: { ...state.thread, thinkingLevel: "high" } };
    expect(decide(next, set("high"), ctx)).toMatchObject({ ok: true, events: [] });
    const cleared = decide(next, set(null), ctx);
    expect(cleared.ok && cleared.events[0]?.payload).not.toHaveProperty("thinkingLevel");
    expect(decide(state, set(null), ctx)).toMatchObject({ ok: true, events: [] });
    expect(decide(state, set(" "), ctx)).toMatchObject({ ok: false });
    expect(decide(state, set("x".repeat(65)), ctx)).toMatchObject({ ok: false });
    expect(decide(null, set("high"), ctx)).toMatchObject({ ok: false });
  });

  it("changes the agent of a thread, drops its model, and refuses while a run is active", () => {
    const thread = {
      id: "t",
      projectId: "p",
      title: "x",
      cwd: "/work",
      createdAt: now,
      updatedAt: now,
      agentId: "pi",
      modelId: "m",
    };
    const state = { thread, runs: [], turnItems: [], runtimeRequests: [], checkpoints: [] };
    const set = (agentId: string, modelId?: string) =>
      ({
        type: "thread.setAgent",
        commandId: "c",
        threadId: "t",
        agentId,
        ...(modelId === undefined ? {} : { modelId }),
      }) as const;
    const ctx = (agentId: string | null) => ({ now, project, worktreeRoot, agentId });

    const changed = decide(state, set("opencode"), ctx("opencode"));
    expect(changed.ok && changed.events).toMatchObject([
      { type: "thread.agentChanged", payload: { id: "t", agentId: "opencode" } },
    ]);
    expect(changed.ok && "modelId" in (changed.events[0] as any).payload).toBe(false);
    const withModel = decide(state, set("opencode", "x"), ctx("opencode"));
    expect(withModel.ok && withModel.events[0]).toMatchObject({ payload: { modelId: "x" } });
    expect(decide(state, set("pi"), ctx("pi"))).toMatchObject({ ok: true, events: [] });
    expect(decide(state, set("nope"), ctx(null))).toEqual({ ok: false, error: "Unknown agent." });
    // 有回合在跑也能换:在跑的回合不受影响,从下一个回合起生效
    const busy = {
      ...state,
      runs: [
        {
          id: "r",
          threadId: "t",
          ordinal: 1,
          status: "running" as const,
          userItemId: "i",
          stopRequested: false,
          startedAt: now,
          completedAt: null,
          error: null,
        },
      ],
    };
    expect(decide(busy, set("opencode"), ctx("opencode"))).toMatchObject({
      ok: true,
      events: [{ type: "thread.agentChanged", payload: { agentId: "opencode" } }],
    });
  });

  it("records remaining usedAgentIds on thread.rewound", () => {
    const thread = {
      id: "t",
      projectId: "p",
      title: "x",
      cwd: "/work",
      createdAt: now,
      updatedAt: now,
      agentId: "b",
    };
    const makeRun = (id: string, ordinal: number, agentId: string) => ({
      id,
      threadId: "t",
      ordinal,
      status: "completed" as const,
      userItemId: `u${ordinal}`,
      stopRequested: false,
      startedAt: now,
      completedAt: now,
      error: null,
      agentId,
    });
    const makeItem = (ordinal: number) => ({
      id: `u${ordinal}`,
      threadId: "t",
      runId: `r${ordinal}`,
      ordinal,
      type: "user_message" as const,
      status: "completed" as const,
      text: `msg ${ordinal}`,
      tool: null,
      updatedAt: now,
    });
    const state = {
      thread,
      runs: [makeRun("r1", 1, "a"), makeRun("r2", 2, "b")],
      turnItems: [makeItem(1), makeItem(2)],
      runtimeRequests: [],
      checkpoints: [],
    };
    // 回退第 2 轮:只剩第 1 轮(a)
    const fromSecond = decide(
      state,
      {
        type: "thread.rewind",
        commandId: "c1",
        threadId: "t",
        fromRunId: "r2",
        runId: "r3",
        itemId: "u3",
      },
      { now, project, worktreeRoot },
    );
    expect(fromSecond.ok && fromSecond.events[0]).toMatchObject({
      type: "thread.rewound",
      payload: { runIds: ["r2"], usedAgentIds: ["a"] },
    });
    // 回退第 1 轮:一轮都不剩,不带 usedAgentIds
    const fromFirst = decide(
      state,
      {
        type: "thread.rewind",
        commandId: "c2",
        threadId: "t",
        fromRunId: "r1",
        runId: "r3",
        itemId: "u3",
      },
      { now, project, worktreeRoot },
    );
    expect(fromFirst.ok).toBe(true);
    if (fromFirst.ok && fromFirst.events[0]?.type === "thread.rewound")
      expect("usedAgentIds" in fromFirst.events[0].payload).toBe(false);
  });

  it("creates a thread inside the project root", () => {
    const decision = decide(
      null,
      { type: "thread.create", commandId: "c", threadId: "t", projectId: "p", title: "x" },
      { now, project, worktreeRoot },
    );
    expect(decision).toMatchObject({ ok: true, effects: [] });
    expect(decision.ok && decision.events[0]).toMatchObject({
      type: "thread.created",
      payload: { id: "t", cwd: "/work" },
    });
  });

  it("creates a thread with its own worktree path and branch, derived from the ids only", () => {
    const git = { ...project, isGit: true };
    const create = {
      type: "thread.create",
      commandId: "c",
      threadId: "abcdef0123456789",
      projectId: "p",
      title: "x",
      worktree: true,
    } as const;
    const decision = decide(null, create, { now, project: git, worktreeRoot });
    expect(decision.ok && decision.events[0]).toMatchObject({
      payload: {
        cwd: "/wt/p/abcdef0123456789",
        worktree: { path: "/wt/p/abcdef0123456789", branch: "zulv/abcdef01" },
      },
    });
    expect(decide(null, create, { now, project: git, worktreeRoot })).toEqual(decision);
  });

  it("records the chosen base branch and branch name, and rejects unsafe ones", () => {
    const git = { ...project, isGit: true };
    const create = {
      type: "thread.create",
      commandId: "c",
      threadId: "abcdef0123456789",
      projectId: "p",
      title: "x",
      worktree: true,
    } as const;
    const ctx = { now, project: git, worktreeRoot };
    const ok = decide(
      null,
      { ...create, baseBranch: "origin/main", branchName: "feat/login" },
      ctx,
    );
    expect(ok.ok && ok.events[0]).toMatchObject({
      payload: {
        worktree: {
          path: "/wt/p/abcdef0123456789",
          branch: "feat/login",
          baseBranch: "origin/main",
        },
      },
    });
    for (const bad of ["--evil", "a..b", "a b", "x.lock", "/abs", "", "a//b", "a@{1}"]) {
      expect(decide(null, { ...create, branchName: bad }, ctx).ok).toBe(false);
      expect(decide(null, { ...create, baseBranch: bad }, ctx).ok).toBe(false);
    }
    // 没有 worktree 就没有基准分支和分支名
    const { worktree: _worktree, ...local } = create;
    expect(decide(null, { ...local, baseBranch: "main" }, ctx).ok).toBe(false);
  });

  it("points the cwd at the matching subdirectory for a project inside a bigger repository", () => {
    const git = { ...project, isGit: true };
    const decision = decide(
      null,
      {
        type: "thread.create",
        commandId: "c",
        threadId: "abcdef0123456789",
        projectId: "p",
        title: "x",
        worktree: true,
      },
      { now, project: git, worktreeRoot, worktreeSubdir: "packages/foo/" },
    );
    expect(decision.ok && decision.events[0]).toMatchObject({
      payload: {
        cwd: "/wt/p/abcdef0123456789/packages/foo",
        worktree: { path: "/wt/p/abcdef0123456789" },
      },
    });
  });

  it("keeps the project root as cwd, with no worktree, by default", () => {
    const decision = decide(
      null,
      { type: "thread.create", commandId: "c", threadId: "t", projectId: "p", title: "x" },
      { now, project: { ...project, isGit: true }, worktreeRoot },
    );
    expect(decision.ok && decision.events[0]).toMatchObject({ payload: { cwd: "/work" } });
    expect(decision.ok && "worktree" in (decision.events[0]!.payload as object)).toBe(false);
  });

  it("gives each scratch thread its own folder under the scratch root, derived from the command", () => {
    const scratch = { id: SCRATCH_PROJECT_ID, name: "No project", rootPath: "/s", isGit: false };
    const create = {
      type: "thread.create",
      commandId: "c",
      threadId: "abcdef0123456789",
      projectId: SCRATCH_PROJECT_ID,
      title: "x",
    } as const;
    const decision = decide(null, create, { now, project: scratch, worktreeRoot });
    expect(decision.ok && decision.events[0]).toMatchObject({
      payload: { projectId: SCRATCH_PROJECT_ID, cwd: "/s/2026-01-01-abcdef01" },
    });
    expect(decide(null, create, { now, project: scratch, worktreeRoot })).toEqual(decision);
    expect(
      decide(null, { ...create, worktree: true }, { now, project: scratch, worktreeRoot }),
    ).toMatchObject({ ok: false });
  });

  it("rejects a worktree for a project that is not a Git repository", () => {
    expect(
      decide(
        null,
        {
          type: "thread.create",
          commandId: "c",
          threadId: "t",
          projectId: "p",
          title: "x",
          worktree: true,
        },
        { now, project, worktreeRoot },
      ),
    ).toEqual({ ok: false, error: "A worktree needs a Git project." });
  });

  describe("thread.delete", () => {
    const del = {
      type: "thread.delete",
      commandId: "c",
      threadId: "t",
      discardWorktree: true,
    } as const;
    const ctx = { now, project, worktreeRoot };

    it("deletes an idle thread and asks for cleanup", () => {
      const decision = decide(state([run({ status: "completed" })]), del, ctx);
      expect(decision).toMatchObject({
        ok: true,
        events: [{ type: "thread.deleted", payload: { id: "t" } }],
        effects: [{ type: "thread.cleanup", threadId: "t", projectId: "p", discardWorktree: true }],
      });
      expect(decision.ok && "worktree" in decision.effects[0]!).toBe(false);
    });

    it("carries the worktree into the cleanup effect", () => {
      const withWorktree = state();
      const decision = decide(
        {
          ...withWorktree,
          thread: { ...withWorktree.thread, worktree: { path: "/wt/p/t", branch: "zulv/t" } },
        },
        { ...del, discardWorktree: false },
        ctx,
      );
      expect(decision.ok && decision.effects[0]).toMatchObject({
        worktree: { path: "/wt/p/t", branch: "zulv/t" },
        discardWorktree: false,
      });
    });

    it("rejects unknown threads and threads that still have active or queued runs", () => {
      expect(decide(null, del, ctx)).toEqual({ ok: false, error: "Unknown thread." });
      for (const status of ["starting", "running", "waiting", "queued"] as const)
        expect(decide(state([run({ status, queuedText: "x" })]), del, ctx)).toEqual({
          ok: false,
          error: "Stop the run and clear the queue first.",
        });
    });
  });

  it("rejects duplicate threads and unknown projects", () => {
    const create = {
      type: "thread.create",
      commandId: "c",
      threadId: "t",
      projectId: "p",
      title: "x",
    } as const;
    expect(decide(state(), create, { now, project, worktreeRoot })).toEqual({
      ok: false,
      error: "Thread already exists.",
    });
    expect(decide(null, create, { now, project: null, worktreeRoot })).toEqual({
      ok: false,
      error: "Unknown project.",
    });
  });

  it("starts a run and asks for a provider turn", () => {
    const decision = decide(state(), message, { now, project, worktreeRoot });
    expect(decision).toMatchObject({
      ok: true,
      effects: [{ type: "provider-turn.start", runId: "r2" }],
    });
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
      "run.created",
      "turn-item.updated",
    ]);
  });

  it("rejects empty messages and unknown threads", () => {
    expect(
      decide(state(), { ...message, text: "  " }, { now, project, worktreeRoot }),
    ).toMatchObject({
      ok: false,
    });
    expect(decide(null, message, { now, project, worktreeRoot })).toEqual({
      ok: false,
      error: "Unknown thread.",
    });
    expect(
      decide(state([run({ status: "completed" })]), message, { now, project, worktreeRoot }),
    ).toMatchObject({
      ok: true,
      effects: [{ type: "provider-turn.start", runId: "r2" }],
    });
  });

  it("carries the attachments of a queued message until it starts, then onto its user item", () => {
    const shot = { id: "a1", name: "shot.png", mimeType: "image/png", size: 4 };
    const withShot = { ...message, attachments: [shot] };
    const ctx = { now, project, worktreeRoot, attachments: [shot] };
    const queued = decide(state([run({ status: "running" })]), withShot, ctx);
    expect(queued.ok && queued.events[0]).toMatchObject({
      payload: { status: "queued", queuedAttachments: [shot] },
    });
    const queuedRun = (queued.ok && queued.events[0]!.payload) as Run;
    const cancelled = decide(
      state([run({ status: "completed" }), queuedRun]),
      { type: "run.interrupt", commandId: "c2", threadId: "t", runId: "r2" },
      { now, project, worktreeRoot },
    );
    expect(cancelled.ok && "queuedAttachments" in (cancelled.events[0]!.payload as object)).toBe(
      false,
    );
    const next = promoteNextQueued(state([run({ status: "running" }), queuedRun]), "r1", now);
    expect(next?.events[0]).toMatchObject({
      type: "turn-item.updated",
      payload: { type: "user_message", text: "hi", attachments: [shot] },
    });
    expect(next?.events[1]?.payload).not.toHaveProperty("queuedAttachments");
  });

  it("queues a message while a run is active, without a user item or an effect", () => {
    for (const status of ["starting", "running", "waiting"] as const) {
      const decision = decide(state([run({ status })]), message, { now, project, worktreeRoot });
      expect(decision).toMatchObject({ ok: true, effects: [] });
      expect(decision.ok && decision.events).toHaveLength(1);
      expect(decision.ok && decision.events[0]).toMatchObject({
        type: "run.created",
        payload: { id: "r2", ordinal: 2, status: "queued", queuedText: "hi" },
      });
    }
  });

  it("keeps queueing behind queued runs and rejects past the limit", () => {
    const queued = (n: number) =>
      run({ id: `q${n}`, ordinal: n + 1, status: "queued", userItemId: `qi${n}`, queuedText: "x" });
    expect(
      decide(state([run({ status: "completed" }), queued(1)]), message, {
        now,
        project,
        worktreeRoot,
      }),
    ).toMatchObject({
      ok: true,
      effects: [],
    });
    const full = Array.from({ length: 20 }, (_, i) => queued(i + 1));
    expect(decide(state([run(), ...full]), message, { now, project, worktreeRoot })).toEqual({
      ok: false,
      error: "The queue is full.",
    });
  });

  it("rejects an item id that a queued run already owns", () => {
    const queued = run({
      id: "q",
      ordinal: 2,
      status: "queued",
      userItemId: "i2",
      queuedText: "x",
    });
    expect(decide(state([run(), queued]), message, { now, project, worktreeRoot })).toEqual({
      ok: false,
      error: "Run or item id already exists.",
    });
  });

  it("cancels a queued run without effects", () => {
    const queued = run({
      id: "q",
      ordinal: 2,
      status: "queued",
      userItemId: "qi",
      queuedText: "x",
    });
    const decision = decide(
      state([run(), queued]),
      { type: "run.interrupt", commandId: "c", threadId: "t", runId: "q" },
      { now, project, worktreeRoot },
    );
    expect(decision).toMatchObject({ ok: true, effects: [] });
    expect(decision.ok && decision.events).toHaveLength(1);
    expect(decision.ok && decision.events[0]).toMatchObject({
      payload: { id: "q", status: "cancelled" },
    });
    expect(decision.ok && "queuedText" in (decision.events[0]!.payload as object)).toBe(false);
  });

  it("starts the next queued run when a starting run is interrupted", () => {
    const queued = run({
      id: "q",
      ordinal: 2,
      status: "queued",
      userItemId: "qi",
      queuedText: "next",
    });
    const decision = decide(
      state([run({ status: "starting" }), queued]),
      { type: "run.interrupt", commandId: "c", threadId: "t", runId: "r1" },
      { now, project, worktreeRoot },
    );
    expect(decision).toMatchObject({
      ok: true,
      effects: [{ type: "provider-turn.start", runId: "q" }],
      cancelEffectTypes: ["provider-turn.start"],
    });
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
      "run.updated",
      "turn-item.updated",
      "run.updated",
    ]);
    expect(decision.ok && decision.events[1]).toMatchObject({
      payload: { id: "qi", runId: "q", text: "next", type: "user_message", ordinal: 1 },
    });
    expect(decision.ok && decision.events[2]).toMatchObject({
      payload: { id: "q", status: "starting" },
    });
  });

  it("interrupts a starting run immediately and cancels its start effect", () => {
    const decision = decide(
      state([run({ status: "starting" })]),
      { type: "run.interrupt", commandId: "c", threadId: "t", runId: "r1" },
      { now, project, worktreeRoot },
    );
    expect(decision).toMatchObject({
      ok: true,
      effects: [],
      cancelEffectTypes: ["provider-turn.start"],
    });
    expect(decision.ok && decision.events[0]).toMatchObject({ payload: { status: "interrupted" } });
  });

  it("only records stopRequested for a delivered run, and is idempotent", () => {
    const interrupt = {
      type: "run.interrupt",
      commandId: "c",
      threadId: "t",
      runId: "r1",
    } as const;
    const first = decide(state([run()]), interrupt, { now, project, worktreeRoot });
    expect(first).toMatchObject({
      ok: true,
      effects: [{ type: "provider-turn.interrupt", runId: "r1" }],
    });
    expect(first.ok && first.events[0]).toMatchObject({
      payload: { status: "running", stopRequested: true },
    });
    expect(
      decide(state([run({ stopRequested: true })]), interrupt, { now, project, worktreeRoot }),
    ).toEqual({
      ok: true,
      events: [],
      effects: [],
    });
    expect(
      decide(state([run({ status: "completed" })]), interrupt, { now, project, worktreeRoot }),
    ).toEqual({
      ok: true,
      events: [],
      effects: [],
    });
  });

  it("resolves a pending request with one of its options", () => {
    const waiting = {
      ...state([run({ status: "waiting" })]),
      runtimeRequests: [
        {
          id: "q",
          threadId: "t",
          runId: "r1",
          title: "Write",
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
          status: "pending" as const,
          selectedOptionId: null,
        },
      ],
    };
    const respond = (optionId: string) =>
      decide(
        waiting,
        {
          type: "runtime-request.respond",
          commandId: "c",
          threadId: "t",
          requestId: "q",
          optionId,
        },
        { now, project, worktreeRoot },
      );
    expect(respond("nope")).toEqual({ ok: false, error: "Unknown option." });
    const decision = respond("allow");
    expect(decision).toMatchObject({
      ok: true,
      effects: [{ type: "runtime-request.respond", requestId: "q", optionId: "allow" }],
    });
    expect(decision.ok && decision.events.map((e) => e.payload)).toMatchObject([
      { status: "resolved", selectedOptionId: "allow" },
      { status: "running" },
    ]);
  });

  describe("settling", () => {
    const later = "2026-01-02T00:00:00.000Z";
    const settled = (): ThreadProjection => {
      const base = state([run({ status: "completed", completedAt: now })]);
      return { ...base, thread: { ...base.thread, settledAt: now } };
    };
    const settle = (projection: ThreadProjection | null, extra: object = {}) =>
      decide(
        projection,
        { type: "thread.settle", commandId: "c", threadId: "t", ...extra },
        { now: later, project, worktreeRoot },
      );

    it("settles an idle thread with the full thread as payload", () => {
      const decision = settle(state([run({ status: "completed", completedAt: now })]));
      expect(decision).toMatchObject({ ok: true, effects: [] });
      expect(decision.ok && decision.events).toMatchObject([
        { type: "thread.settled", payload: { id: "t", settledAt: later } },
      ]);
    });

    it("refuses to settle while a run is active or queued, and for unknown threads", () => {
      const error = "Stop the run and clear the queue first.";
      expect(settle(state([run()]))).toEqual({ ok: false, error });
      expect(settle(state([run({ status: "queued", startedAt: null })]))).toEqual({
        ok: false,
        error,
      });
      expect(settle(null)).toEqual({ ok: false, error: "Unknown thread." });
    });

    it("is idempotent when the thread is already settled", () => {
      expect(settle(settled())).toEqual({ ok: true, events: [], effects: [] });
    });

    it("re-checks the last activity when asked to (automatic settling)", () => {
      const done = state([run({ status: "completed", completedAt: later })]);
      expect(settle(done, { ifIdleBefore: later })).toEqual({
        ok: false,
        error: "The thread was active again.",
      });
      expect(settle(done, { ifIdleBefore: "2026-01-03T00:00:00.000Z" })).toMatchObject({
        ok: true,
        events: [{ type: "thread.settled" }],
      });
    });

    it("unsettles, recording the time as activity, and does nothing for a thread that is not settled", () => {
      const unsettle = (projection: ThreadProjection) =>
        decide(
          projection,
          { type: "thread.unsettle", commandId: "c", threadId: "t" },
          { now: later, project, worktreeRoot },
        );
      const decision = unsettle(settled());
      const payload = decision.ok ? decision.events[0]?.payload : undefined;
      expect(decision.ok && decision.events[0]).toMatchObject({ type: "thread.unsettled" });
      expect(payload).toMatchObject({ unsettledAt: later });
      expect(payload).not.toHaveProperty("settledAt");
      expect(unsettle(state())).toEqual({ ok: true, events: [], effects: [] });
    });

    it("pins (bringing a settled thread back) and unpins, both idempotent", () => {
      const ctx = { now: later, project, worktreeRoot };
      const pin = (projection: ThreadProjection | null) =>
        decide(projection, { type: "thread.pin", commandId: "c", threadId: "t" }, ctx);
      const unpin = (projection: ThreadProjection) =>
        decide(projection, { type: "thread.unpin", commandId: "c", threadId: "t" }, ctx);
      const pinned = pin(settled());
      expect(pinned.ok && pinned.events).toMatchObject([
        { type: "thread.pinned", payload: { id: "t", pinnedAt: later, unsettledAt: later } },
      ]);
      const pinnedThread = pinned.ok ? pinned.events[0]?.payload : undefined;
      expect(pinnedThread).not.toHaveProperty("settledAt");
      const pinnedState = { ...state(), thread: { ...state().thread, pinnedAt: now } };
      expect(pin(pinnedState)).toEqual({ ok: true, events: [], effects: [] });
      const unpinned = unpin(pinnedState);
      expect(unpinned.ok && unpinned.events[0]).toMatchObject({ type: "thread.unpinned" });
      expect(unpinned.ok ? unpinned.events[0]?.payload : undefined).not.toHaveProperty("pinnedAt");
      expect(unpin(state())).toEqual({ ok: true, events: [], effects: [] });
      expect(pin(null)).toEqual({ ok: false, error: "Unknown thread." });
    });
    it("unpins a thread when it is settled", () => {
      const base = state([run({ status: "completed", completedAt: now })]);
      const decision = settle({ ...base, thread: { ...base.thread, pinnedAt: now } });
      const payload = decision.ok ? decision.events[0]?.payload : undefined;
      expect(payload).toMatchObject({ settledAt: later });
      expect(payload).not.toHaveProperty("pinnedAt");
    });
    it("brings a settled thread back before it starts or queues a new message", () => {
      const decision = decide(settled(), message, { now: later, project, worktreeRoot });
      expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
        "thread.unsettled",
        "run.created",
        "turn-item.updated",
      ]);
    });
  });

  describe("thread titles", () => {
    const later = "2026-01-01T00:05:00.000Z";
    const ctx = { now, project, worktreeRoot, autoTitle: true };
    const titled = (thread: Partial<ThreadProjection["thread"]> = {}): ThreadProjection => ({
      ...state(),
      thread: { ...state().thread, ...thread },
    });
    const generate = (decision: ReturnType<typeof decide>) =>
      decision.ok ? decision.effects.filter((e) => e.type === "thread.title.generate") : [];

    it("seeds the title from the first message and asks for a generated one", () => {
      const decision = decide(titled(), { ...message, text: "  \n fix the login bug \nmore" }, ctx);
      expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
        "thread.titleChanged",
        "run.created",
        "turn-item.updated",
      ]);
      expect(decision.ok && decision.events[0]?.payload).toMatchObject({
        title: "fix the login bug",
        titleRegeneration: { requestId: "c", startedAt: now },
      });
      expect(generate(decision)).toEqual([
        { type: "thread.title.generate", requestId: "c", mode: "initial" },
      ]);
      // provider-turn.start comes first, so the turn never waits for the title
      expect(decision.ok && decision.effects[0]).toEqual({
        type: "provider-turn.start",
        runId: "r2",
      });
    });

    it("leaves the title alone when it was chosen, when it is not the first message, or when off", () => {
      expect(generate(decide(titled({ titleRenamed: true }), message, ctx))).toEqual([]);
      expect(generate(decide(state([run({ status: "completed" })]), message, ctx))).toEqual([]);
      expect(generate(decide(titled(), message, { ...ctx, autoTitle: false }))).toEqual([]);
      expect(
        generate(
          decide(titled({ titleRegeneration: { requestId: "x", startedAt: now } }), message, ctx),
        ),
      ).toEqual([]);
    });

    it("drops the previous next-step suggestion when a message is sent", () => {
      const withSuggestion = {
        ...state([run({ status: "completed" })]),
        thread: { ...state().thread, promptSuggestion: "run the tests" },
      };
      const decision = decide(withSuggestion, message, ctx);
      expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
        "thread.promptSuggestionChanged",
        "run.created",
        "turn-item.updated",
      ]);
      expect(decision.ok && decision.events[0]?.payload).not.toHaveProperty("promptSuggestion");
      const plain = decide(state([run({ status: "completed" })]), message, ctx);
      expect(plain.ok && plain.events.map((e) => e.type)).toEqual([
        "run.created",
        "turn-item.updated",
      ]);
    });

    it("renames by hand: single line, capped, not auto-overwritten, cancelling a pending generation", () => {
      const rename = (title: string, projection = titled()) =>
        decide(projection, { type: "thread.rename", commandId: "c", threadId: "t", title }, ctx);
      const decision = rename("  my \n  title ");
      expect(decision).toMatchObject({
        ok: true,
        cancelEffectTypes: ["thread.title.generate"],
        events: [
          { type: "thread.titleChanged", payload: { title: "my title", titleRenamed: true } },
        ],
        // 写进 agent 自己的会话记录
        effects: [{ type: "provider-session.title", threadId: "t" }],
      });
      const long = rename("x".repeat(500));
      const longPayload = long.ok ? long.events[0]?.payload : undefined;
      expect(longPayload).toMatchObject({ title: "x".repeat(200) });
      expect(rename("   ")).toEqual({ ok: false, error: "The title cannot be empty." });
      expect(
        decide(null, { type: "thread.rename", commandId: "c", threadId: "t", title: "x" }, ctx),
      ).toEqual({ ok: false, error: "Unknown thread." });
      // drops the pending generation and the last error
      const cleared = rename(
        "new",
        titled({
          titleRegeneration: { requestId: "x", startedAt: now },
          titleError: { key: "title.generationFailed" },
        }),
      );
      const payload = cleared.ok ? cleared.events[0]?.payload : undefined;
      expect(payload).not.toHaveProperty("titleRegeneration");
      expect(payload).not.toHaveProperty("titleError");
      // same title again: nothing to do
      expect(rename("same", titled({ title: "same", titleRenamed: true }))).toEqual({
        ok: true,
        events: [],
        effects: [],
      });
    });

    it("regenerates the title once there is a message, and does not start a second one", () => {
      const regenerate = (projection: ThreadProjection, at = later) =>
        decide(
          projection,
          { type: "thread.regenerateTitle", commandId: "c2", threadId: "t" },
          { ...ctx, now: at },
        );
      expect(regenerate(state())).toEqual({ ok: false, error: "Send a message first." });
      const started = regenerate(state([run({ status: "completed" })]));
      expect(started).toMatchObject({
        ok: true,
        events: [
          { type: "thread.titleChanged", payload: { titleRegeneration: { requestId: "c2" } } },
        ],
        effects: [{ type: "thread.title.generate", requestId: "c2", mode: "regenerate" }],
      });
      const running = {
        ...state([run({ status: "completed" })]),
        thread: {
          ...state().thread,
          titleRegeneration: { requestId: "c1", startedAt: "2026-01-01T00:04:30.000Z" },
        },
      };
      expect(regenerate(running)).toEqual({ ok: true, events: [], effects: [] });
      // a generation that never came back does not block it forever
      expect(regenerate(running, "2026-01-01T00:10:00.000Z")).toMatchObject({
        events: [{ payload: { titleRegeneration: { requestId: "c2" } } }],
      });
    });
  });
});

describe("context management", () => {
  const compact = {
    type: "thread.compact",
    commandId: "c",
    threadId: "t",
    runId: "rc",
    itemId: "ic",
  } as const;
  const done = run({ status: "completed", completedAt: now });

  it("refuses to compact before anything happened, or twice", () => {
    expect(decide(state(), compact, { now, project, worktreeRoot })).toEqual({
      ok: false,
      error: "There is nothing to compact yet.",
    });
    const queued = run({ id: "rq", ordinal: 2, status: "queued", kind: "compact" });
    expect(decide(state([done, queued]), compact, { now, project, worktreeRoot })).toEqual({
      ok: false,
      error: "A compaction is already queued.",
    });
  });

  it("starts a compaction right away when idle, with a running compaction item", () => {
    const decision = decide(
      state([done]),
      { ...compact, instructions: " keep the file list " },
      { now, project, worktreeRoot },
    );
    expect(decision.ok && decision.events.map((event) => event.payload)).toMatchObject([
      { id: "rc", status: "starting", kind: "compact", compactInstructions: "keep the file list" },
      {
        id: "ic",
        runId: "rc",
        type: "compaction",
        status: "running",
        compaction: { trigger: "manual", mode: "fallback" },
      },
    ]);
    expect(decision.ok && decision.effects).toEqual([{ type: "provider-turn.start", runId: "rc" }]);
  });

  it("queues a compaction behind a running turn and turns it into a compaction item when promoted", () => {
    const busy = state([done, run({ id: "r2", ordinal: 2 })]);
    const decision = decide(busy, compact, { now, project, worktreeRoot });
    expect(decision.ok && decision.events.map((event) => event.type)).toEqual(["run.created"]);
    expect(decision.ok && decision.effects).toEqual([]);
    const queued = decision.ok ? (decision.events[0]!.payload as Run) : null;
    const next = promoteNextQueued(
      state([done, run({ id: "r2", ordinal: 2 }), queued!]),
      "r2",
      now,
    );
    expect(next?.events[0]?.payload).toMatchObject({ id: "ic", type: "compaction" });
  });

  it("marks the compaction item failed when a starting compaction is interrupted", () => {
    const started = decide(state([done]), compact, { now, project, worktreeRoot });
    const [created, item] = started.ok ? started.events : [];
    const projection = {
      ...state([done, created!.payload as Run]),
      turnItems: [item!.payload as any],
    };
    const stop = decide(
      projection,
      { type: "run.interrupt", commandId: "s", threadId: "t", runId: "rc" },
      { now, project, worktreeRoot },
    );
    expect(
      stop.ok && stop.events.map((event) => [event.type, (event.payload as any).status]),
    ).toEqual([
      ["turn-item.updated", "failed"],
      ["run.updated", "interrupted"],
    ]);
  });

  it("sets and clears the context size, and drops it with the usage when the agent changes", () => {
    const set = decide(
      state(),
      { type: "thread.setContextWindow", commandId: "c", threadId: "t", contextWindow: 1_000_000 },
      { now, project, worktreeRoot },
    );
    expect(set.ok && set.events[0]).toMatchObject({
      type: "thread.contextWindowChanged",
      payload: { contextWindow: 1_000_000 },
    });
    expect(
      decide(
        state(),
        { type: "thread.setContextWindow", commandId: "c", threadId: "t", contextWindow: 12.5 },
        { now, project, worktreeRoot },
      ).ok,
    ).toBe(false);
    const withContext = {
      ...state(),
      thread: {
        ...state().thread,
        agentId: "a",
        contextWindow: 1_000_000,
        context: {
          used: 1,
          size: 2,
          agentId: "a",
          nativeCompaction: false,
          autoCompacts: false,
          updatedAt: now,
        },
      },
    };
    const switched = decide(
      withContext,
      { type: "thread.setAgent", commandId: "c", threadId: "t", agentId: "b" },
      { now, project, worktreeRoot, agentId: "b" },
    );
    const payload = switched.ok ? (switched.events[0]!.payload as any) : null;
    expect(payload.contextWindow).toBeUndefined();
    expect(payload.context).toBeUndefined();
  });

  it("sets and clears the speed, and drops it when the agent changes", () => {
    const ctx = { now, project, worktreeRoot };
    const set = decide(
      state(),
      { type: "thread.setSpeed", commandId: "c", threadId: "t", speed: "fast" },
      ctx,
    );
    expect(set.ok && set.events[0]).toMatchObject({
      type: "thread.speedChanged",
      payload: { speed: "fast" },
    });
    const fast = { ...state(), thread: { ...state().thread, agentId: "a", speed: "fast" } };
    expect(
      decide(fast, { type: "thread.setSpeed", commandId: "c", threadId: "t", speed: "fast" }, ctx),
    ).toEqual({ ok: true, events: [], effects: [] });
    const cleared = decide(
      fast,
      { type: "thread.setSpeed", commandId: "c", threadId: "t", speed: null },
      ctx,
    );
    expect(cleared.ok && (cleared.events[0]!.payload as any).speed).toBeUndefined();
    expect(
      decide(state(), { type: "thread.setSpeed", commandId: "c", threadId: "t", speed: " " }, ctx)
        .ok,
    ).toBe(false);
    const switched = decide(
      fast,
      { type: "thread.setAgent", commandId: "c", threadId: "t", agentId: "b" },
      { ...ctx, agentId: "b" },
    );
    expect(switched.ok && (switched.events[0]!.payload as any).speed).toBeUndefined();
  });

  it("asks for an automatic compaction only past the threshold, for agents that do not compact themselves", () => {
    const usage = (used: number, autoCompacts = false) => ({
      ...state([done]),
      thread: {
        ...state().thread,
        context: {
          used,
          size: 100_000,
          agentId: "a",
          nativeCompaction: false,
          autoCompacts,
          updatedAt: now,
        },
      },
    });
    expect(autoCompactionAfter(usage(90_000), done, "completed", 85)).toBe(true);
    expect(autoCompactionAfter(usage(80_000), done, "completed", 85)).toBe(false);
    expect(autoCompactionAfter(usage(90_000, true), done, "completed", 85)).toBe(false);
    expect(autoCompactionAfter(usage(90_000), done, "failed", 85)).toBe(false);
    expect(autoCompactionAfter(usage(90_000), done, "completed", 0)).toBe(false);
    expect(autoCompactionAfter(usage(90_000), { ...done, kind: "compact" }, "completed", 85)).toBe(
      false,
    );
    expect(autoCompactionAfter(state([done]), done, "completed", 85)).toBe(false);
  });
});

describe("decide: rewind", () => {
  const item = (id: string, runId: string, ordinal: number, overrides = {}) => ({
    id,
    threadId: "t",
    runId,
    ordinal,
    type: "user_message" as const,
    status: "completed" as const,
    text: `text ${id}`,
    tool: null,
    updatedAt: now,
    ...overrides,
  });
  const history = (): ThreadProjection => ({
    ...state([
      run({ id: "r1", ordinal: 1, userItemId: "u1", status: "completed" }),
      run({ id: "r2", ordinal: 2, userItemId: "u2", status: "completed" }),
      run({ id: "r3", ordinal: 3, userItemId: "u3", status: "failed" }),
    ]),
    turnItems: [
      item("u1", "r1", 1),
      item("a1", "r1", 2, { type: "assistant_message" }),
      item("u2", "r2", 3, {
        attachments: [{ id: "img", name: "a.png", mimeType: "image/png", size: 1 }],
      }),
      item("a2", "r2", 4, { type: "assistant_message" }),
      item("u3", "r3", 5),
    ],
    checkpoints: [{ runId: "r2", threadId: "t", capturedAt: now, files: [] }],
    thread: {
      ...state().thread,
      context: {
        used: 1,
        size: 2,
        agentId: "pi",
        nativeCompaction: false,
        autoCompacts: false,
        updatedAt: now,
      },
    },
  });
  const rewind = (overrides = {}) =>
    ({
      type: "thread.rewind",
      commandId: "c",
      threadId: "t",
      fromRunId: "r2",
      runId: "n",
      itemId: "ni",
      ...overrides,
    }) as const;
  const ctx = { now, project, worktreeRoot };

  it("drops the turn and everything after it, then restarts it with the same message", () => {
    const decision = decide(history(), rewind(), ctx);
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    const [rewound, created, userItem] = decision.events;
    expect(rewound).toMatchObject({ type: "thread.rewound", payload: { runIds: ["r2", "r3"] } });
    expect(rewound!.payload).not.toHaveProperty("thread.context");
    expect(created).toMatchObject({
      type: "run.created",
      payload: { id: "n", ordinal: 2, status: "starting", rewind: "regenerate" },
    });
    expect(userItem).toMatchObject({
      type: "turn-item.updated",
      payload: { id: "ni", ordinal: 3, text: "text u2", attachments: [{ id: "img" }] },
    });
    expect(decision.effects).toEqual([
      { type: "thread.rewind", runId: "n", fromRunOrdinal: 2, restoreFiles: false },
      { type: "provider-turn.start", runId: "n" },
    ]);
  });

  it("uses the edited text and attachments, and asks to restore the files", () => {
    const decision = decide(
      history(),
      rewind({ text: "edited", attachments: [], restoreFiles: true }),
      ctx,
    );
    expect(decision.ok && decision.events[1]).toMatchObject({ payload: { rewind: "edit" } });
    expect(decision.ok && decision.events[2]!.payload).toMatchObject({ text: "edited" });
    expect(decision.ok && decision.events[2]!.payload).not.toHaveProperty("attachments");
    expect(decision.ok && decision.effects[0]).toMatchObject({ restoreFiles: true });
  });

  it("titles the thread again when the first message is edited", () => {
    const decision = decide(history(), rewind({ fromRunId: "r1", text: "new start" }), {
      ...ctx,
      autoTitle: true,
    });
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
      "thread.rewound",
      "thread.titleChanged",
      "run.created",
      "turn-item.updated",
    ]);
    expect(decision.ok && decision.effects.map((e) => e.type)).toEqual([
      "thread.rewind",
      "provider-turn.start",
      "thread.title.generate",
    ]);
  });

  it("rejects while busy, for compaction turns, and for an empty message", () => {
    const busy = history();
    const running = {
      ...busy,
      runs: [...busy.runs, run({ id: "r4", ordinal: 4, userItemId: "u4" })],
    };
    expect(decide(running, rewind(), ctx)).toMatchObject({ ok: false });
    const compact = {
      ...history(),
      runs: history().runs.map((r) => (r.id === "r2" ? { ...r, kind: "compact" as const } : r)),
    };
    expect(decide(compact, rewind(), ctx)).toMatchObject({ ok: false });
    expect(decide(history(), rewind({ text: " ", attachments: [] }), ctx)).toMatchObject({
      ok: false,
      error: "Empty message.",
    });
    expect(decide(history(), rewind({ fromRunId: "nope" }), ctx)).toMatchObject({ ok: false });
  });
});

describe("decide: fork", () => {
  const source = (): ThreadProjection => ({
    thread: {
      id: "src",
      projectId: "p",
      title: "Source",
      cwd: "/wt/p/src/pkg",
      createdAt: now,
      updatedAt: now,
      worktree: { path: "/wt/p/src", branch: "zulv/src" },
      agentId: "pi",
      modelId: "m",
      runtimeMode: "full-access",
    },
    runs: [
      run({ id: "r1", threadId: "src", ordinal: 1, userItemId: "u1", status: "completed" }),
      run({ id: "r2", threadId: "src", ordinal: 2, userItemId: "u2", status: "cancelled" }),
      run({ id: "r3", threadId: "src", ordinal: 3, userItemId: "u3", status: "interrupted" }),
      run({ id: "r4", threadId: "src", ordinal: 4, userItemId: "u4", status: "completed" }),
    ],
    turnItems: [
      {
        id: "u1",
        threadId: "src",
        runId: "r1",
        ordinal: 1,
        type: "user_message",
        status: "completed",
        text: "one",
        tool: null,
        updatedAt: now,
        attachments: [{ id: "img", name: "a.png", mimeType: "image/png", size: 1 }],
      },
      {
        id: "u3",
        threadId: "src",
        runId: "r3",
        ordinal: 2,
        type: "user_message",
        status: "completed",
        text: "three",
        tool: null,
        updatedAt: now,
      },
      {
        id: "u4",
        threadId: "src",
        runId: "r4",
        ordinal: 3,
        type: "user_message",
        status: "completed",
        text: "four",
        tool: null,
        updatedAt: now,
      },
    ],
    runtimeRequests: [],
    checkpoints: [{ runId: "r3", threadId: "src", capturedAt: now, files: [] }],
  });
  const fork = (throughRunId: string | null) =>
    ({
      type: "thread.fork",
      commandId: "c",
      threadId: "newthread",
      sourceThreadId: "src",
      throughRunId,
      title: " Branch ",
    }) as const;
  const ctx = (src: ThreadProjection | null = source()) => ({
    now,
    project: { ...project, isGit: true },
    worktreeRoot,
    fork: { source: src, newId: (id: string) => `n-${id}` },
  });

  it("copies the settings and the turns up to the fork point, renumbered, with new ids", () => {
    const decision = decide(null, fork("r3"), ctx());
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    const [created, ...rest] = decision.events;
    expect(created).toMatchObject({
      type: "thread.created",
      payload: {
        id: "newthread",
        title: "Branch",
        agentId: "pi",
        modelId: "m",
        runtimeMode: "full-access",
        worktree: { path: "/wt/p/newthread", branch: "zulv/newthrea" },
        forkedFrom: { threadId: "src", title: "Source", throughOrdinal: 2 },
      },
    });
    expect(created!.payload).toMatchObject({ cwd: "/wt/p/newthread/pkg" });
    expect(
      rest.map((e) => [
        e.type,
        (e.payload as { id?: string; runId?: string }).id ?? (e.payload as { runId: string }).runId,
      ]),
    ).toEqual([
      ["run.created", "n-r1"],
      ["run.created", "n-r3"],
      ["turn-item.updated", "n-u1"],
      ["turn-item.updated", "n-u3"],
      ["checkpoint.captured", "n-r3"],
    ]);
    expect(rest[1]!.payload).toMatchObject({
      ordinal: 2,
      userItemId: "n-u3",
      threadId: "newthread",
    });
    expect(rest[2]!.payload).toMatchObject({ runId: "n-r1", attachments: [{ id: "n-img" }] });
    expect(decision.effects).toEqual([
      {
        type: "thread.fork.prepare",
        sourceThreadId: "src",
        refs: [
          { from: 1, to: 1 },
          { from: 3, to: 2 },
        ],
      },
    ]);
  });

  it("copies only the settings without a fork point", () => {
    const decision = decide(null, fork(null), ctx());
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["thread.created"]);
    expect(decision.ok && decision.events[0]!.payload).toMatchObject({
      forkedFrom: { throughOrdinal: 0 },
    });
  });

  it("rejects an unfinished turn, an unknown source, or an existing thread", () => {
    const running = source();
    const live = {
      ...running,
      runs: running.runs.map((r) => (r.id === "r4" ? { ...r, status: "running" as const } : r)),
    };
    expect(decide(null, fork("r4"), ctx(live))).toMatchObject({ ok: false });
    expect(decide(null, fork("r1"), ctx(null))).toMatchObject({ ok: false });
    expect(decide(source(), fork("r1"), ctx())).toMatchObject({ ok: false });
  });
});

describe("decide: steering", () => {
  const ctx = { now, project, worktreeRoot };
  const active = run({ steerable: true });
  const queued = run({
    id: "q",
    ordinal: 2,
    status: "queued",
    userItemId: "qi",
    startedAt: null,
    queuedText: "later",
  });

  it("queues the message and tries to steer it into a steerable turn", () => {
    const decision = decide(state([active]), { ...message, steer: true }, ctx);
    expect(decision.ok && decision.events[0]).toMatchObject({
      type: "run.created",
      payload: { id: "r2", status: "queued", steering: true },
    });
    expect(decision.ok && decision.effects).toEqual([{ type: "provider-turn.steer", runId: "r2" }]);
  });

  it("just queues when the turn cannot take it", () => {
    for (const current of [
      run(),
      run({ steerable: true, stopRequested: true }),
      run({ steerable: true, status: "starting" }),
      run({ steerable: true, kind: "compact" }),
    ]) {
      const decision = decide(state([current]), { ...message, steer: true }, ctx);
      expect(decision.ok && decision.events[0]).toMatchObject({ payload: { status: "queued" } });
      expect(decision.ok && "steering" in decision.events[0]!.payload!).toBe(false);
      expect(decision.ok && decision.effects).toEqual([]);
    }
  });

  it("starts right away on an idle thread", () => {
    const decision = decide(state([]), { ...message, steer: true }, ctx);
    expect(decision.ok && decision.effects[0]).toEqual({
      type: "provider-turn.start",
      runId: "r2",
    });
  });

  it("steers an existing queued message, and refuses what cannot be steered", () => {
    const steer = { type: "run.steer", commandId: "c", threadId: "t", runId: "q" } as const;
    const decision = decide(state([active, queued]), steer, ctx);
    expect(decision.ok && decision.events[0]).toMatchObject({
      type: "run.updated",
      payload: { id: "q", steering: true },
    });
    expect(decision.ok && decision.effects).toEqual([{ type: "provider-turn.steer", runId: "q" }]);
    expect(decide(state([run(), queued]), steer, ctx).ok).toBe(false);
    expect(decide(state([active, { ...queued, kind: "compact" }]), steer, ctx).ok).toBe(false);
    expect(decide(state([active, { ...queued, status: "starting" }]), steer, ctx).ok).toBe(false);
    expect(decide(state([active, { ...queued, steering: true }]), steer, ctx)).toEqual({
      ok: true,
      events: [],
      effects: [],
    });
  });

  it("does not edit or cancel a message while it is being delivered", () => {
    const delivering = state([active, { ...queued, steering: true }]);
    const reason = { ok: false, error: "This message is being delivered." };
    expect(
      decide(
        delivering,
        { type: "run.editQueued", commandId: "c", threadId: "t", runId: "q", text: "x" },
        ctx,
      ),
    ).toEqual(reason);
    expect(
      decide(delivering, { type: "run.interrupt", commandId: "c", threadId: "t", runId: "q" }, ctx),
    ).toEqual(reason);
  });

  it("starts a message whose steer did not land as the next turn", () => {
    const next = promoteNextQueued(
      state([run({ status: "completed" }), { ...queued, steering: true }]),
      "r1",
      now,
    );
    expect(next?.events[1]).toMatchObject({ type: "run.updated", payload: { status: "starting" } });
    expect("steering" in next!.events[1]!.payload!).toBe(false);
  });
});
