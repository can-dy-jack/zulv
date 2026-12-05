import type { Run, ThreadProjection } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { decide } from "./decide.ts";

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
  it("creates a thread inside the project root", () => {
    const decision = decide(
      null,
      { type: "thread.create", commandId: "c", threadId: "t", projectId: "p", title: "x" },
      { now, project },
    );
    expect(decision).toMatchObject({ ok: true, effects: [] });
    expect(decision.ok && decision.events[0]).toMatchObject({
      type: "thread.created",
      payload: { id: "t", cwd: "/work" },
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
    expect(decide(state(), create, { now, project })).toEqual({
      ok: false,
      error: "Thread already exists.",
    });
    expect(decide(null, create, { now, project: null })).toEqual({
      ok: false,
      error: "Unknown project.",
    });
  });

  it("starts a run and asks for a provider turn", () => {
    const decision = decide(state(), message, { now, project });
    expect(decision).toMatchObject({
      ok: true,
      effects: [{ type: "provider-turn.start", runId: "r2" }],
    });
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
      "run.created",
      "turn-item.updated",
    ]);
  });

  it("rejects empty messages, unknown threads and a second active run", () => {
    expect(decide(state(), { ...message, text: "  " }, { now, project })).toMatchObject({
      ok: false,
    });
    expect(decide(null, message, { now, project })).toEqual({
      ok: false,
      error: "Unknown thread.",
    });
    for (const status of ["starting", "running", "waiting"] as const)
      expect(decide(state([run({ status })]), message, { now, project })).toEqual({
        ok: false,
        error: "A run is already active.",
      });
    expect(decide(state([run({ status: "completed" })]), message, { now, project })).toMatchObject({
      ok: true,
    });
  });

  it("interrupts a starting run immediately and cancels its start effect", () => {
    const decision = decide(
      state([run({ status: "starting" })]),
      { type: "run.interrupt", commandId: "c", threadId: "t", runId: "r1" },
      { now, project },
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
    const first = decide(state([run()]), interrupt, { now, project });
    expect(first).toMatchObject({
      ok: true,
      effects: [{ type: "provider-turn.interrupt", runId: "r1" }],
    });
    expect(first.ok && first.events[0]).toMatchObject({
      payload: { status: "running", stopRequested: true },
    });
    expect(decide(state([run({ stopRequested: true })]), interrupt, { now, project })).toEqual({
      ok: true,
      events: [],
      effects: [],
    });
    expect(decide(state([run({ status: "completed" })]), interrupt, { now, project })).toEqual({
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
        { now, project },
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
});
