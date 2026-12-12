import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { AutoCompactPercent } from "./rpc.ts";
import {
  recordUsedAgent,
  threadActivityAt,
  usedAgentsFromRuns,
  Command,
  Run,
  Thread,
  TurnItem,
  DomainEvent,
  EffectRequest,
  ThreadStreamItem,
  type Checkpoint,
  type RuntimeRequest,
} from "./ade.ts";

const roundTrip = <S extends Schema.Constraint>(schema: S, value: S["Type"]) => {
  const encoded = Schema.encodeSync(Schema.fromJsonString(schema as never))(value as never);
  return Schema.decodeUnknownSync(Schema.fromJsonString(schema as never))(encoded);
};

const now = "2026-01-01T00:00:00.000Z";
const thread: Thread = {
  id: "t",
  projectId: "p",
  title: "x",
  cwd: "/",
  createdAt: now,
  updatedAt: now,
};
const run: Run = {
  id: "r",
  threadId: "t",
  ordinal: 1,
  status: "starting",
  userItemId: "i",
  stopRequested: false,
  startedAt: null,
  completedAt: null,
  error: null,
};
const item: TurnItem = {
  id: "i",
  threadId: "t",
  runId: "r",
  ordinal: 1,
  type: "tool_call",
  status: "running",
  text: "",
  tool: { kind: "edit", nativeId: "tc1" },
  updatedAt: now,
};
const request: RuntimeRequest = {
  id: "q",
  threadId: "t",
  runId: "r",
  title: "Write",
  options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  status: "pending",
  selectedOptionId: null,
};
const checkpoint: Checkpoint = {
  runId: "r",
  threadId: "t",
  capturedAt: now,
  files: [{ path: "a", additions: 1, deletions: 0 }],
};

describe("Command", () => {
  it("round-trips every command type", () => {
    const commands: ReadonlyArray<Command> = [
      { type: "thread.create", commandId: "c", threadId: "t", projectId: "p", title: "x" },
      {
        type: "message.dispatch",
        commandId: "c",
        threadId: "t",
        runId: "r",
        itemId: "i",
        text: "hi",
      },
      { type: "run.interrupt", commandId: "c", threadId: "t", runId: "r" },
      {
        type: "runtime-request.respond",
        commandId: "c",
        threadId: "t",
        requestId: "q",
        optionId: "o",
      },
    ];
    for (const command of commands) expect(roundTrip(Command, command)).toEqual(command);
  });

  it("round-trips a worktree thread.create, and a thread that has a worktree", () => {
    const create: Command = {
      type: "thread.create",
      commandId: "c",
      threadId: "t",
      projectId: "p",
      title: "x",
      worktree: true,
    };
    expect(roundTrip(Command, create)).toEqual(create);
    const withWorktree: Thread = { ...thread, worktree: { path: "/wt/p/t", branch: "zulv/t" } };
    const event: DomainEvent = {
      type: "thread.created",
      threadId: "t",
      occurredAt: now,
      payload: withWorktree,
    };
    expect(roundTrip(DomainEvent, event)).toEqual(event);
  });

  it("round-trips thread.delete and thread.deleted", () => {
    const command: Command = {
      type: "thread.delete",
      commandId: "c",
      threadId: "t",
      discardWorktree: true,
    };
    expect(roundTrip(Command, command)).toEqual(command);
    const event: DomainEvent = {
      type: "thread.deleted",
      threadId: "t",
      occurredAt: now,
      payload: { id: "t" },
    };
    expect(roundTrip(DomainEvent, event)).toEqual(event);
  });

  it("round-trips the settle commands and events", () => {
    for (const command of [
      { type: "thread.settle", commandId: "c", threadId: "t", ifIdleBefore: now },
      { type: "thread.settle", commandId: "c", threadId: "t" },
      { type: "thread.unsettle", commandId: "c", threadId: "t" },
      { type: "thread.pin", commandId: "c", threadId: "t" },
      { type: "thread.unpin", commandId: "c", threadId: "t" },
    ] as const)
      expect(roundTrip(Command, command)).toEqual(command);
    for (const type of [
      "thread.settled",
      "thread.unsettled",
      "thread.pinned",
      "thread.unpinned",
    ] as const) {
      const event: DomainEvent = {
        type,
        threadId: "t",
        occurredAt: now,
        payload: { ...thread, settledAt: now, unsettledAt: now, pinnedAt: now },
      };
      expect(roundTrip(DomainEvent, event)).toEqual(event);
    }
  });

  it("round-trips the title commands, the title event and a thread's title state", () => {
    for (const command of [
      { type: "thread.rename", commandId: "c", threadId: "t", title: "Mine" },
      { type: "thread.regenerateTitle", commandId: "c", threadId: "t" },
      {
        type: "thread.create",
        commandId: "c",
        threadId: "t",
        projectId: "p",
        title: "x",
        titleRenamed: true,
      },
    ] as const)
      expect(roundTrip(Command, command)).toEqual(command);
    const event: DomainEvent = {
      type: "thread.titleChanged",
      threadId: "t",
      occurredAt: now,
      payload: {
        ...thread,
        titleRenamed: true,
        titleRegeneration: { requestId: "c", startedAt: now },
        titleError: { key: "title.generationFailed", params: { detail: "x" } },
      },
    };
    expect(roundTrip(DomainEvent, event)).toEqual(event);
    const generate: EffectRequest = {
      type: "thread.title.generate",
      requestId: "c",
      mode: "initial",
    };
    expect(roundTrip(EffectRequest, generate)).toEqual(generate);
  });

  it("takes the latest of creation, unsettling and the latest run as the activity time", () => {
    const later = "2026-02-01T00:00:00.000Z";
    const latest = "2026-03-01T00:00:00.000Z";
    expect(threadActivityAt(thread, null)).toBe(now);
    expect(threadActivityAt({ ...thread, unsettledAt: later }, null)).toBe(later);
    expect(threadActivityAt(thread, { startedAt: null, completedAt: null })).toBe(now);
    expect(
      threadActivityAt({ ...thread, unsettledAt: later }, { startedAt: now, completedAt: latest }),
    ).toBe(latest);
  });

  it("rejects unknown types and missing fields", () => {
    const decode = Schema.decodeUnknownSync(Command);
    expect(() => decode({ type: "nope" })).toThrow();
    expect(() => decode({ type: "run.interrupt", commandId: "c" })).toThrow();
  });
});

describe("DomainEvent", () => {
  it("round-trips every event type", () => {
    const events: ReadonlyArray<DomainEvent> = [
      { type: "thread.created", threadId: "t", occurredAt: now, payload: thread },
      { type: "run.created", threadId: "t", occurredAt: now, payload: run },
      {
        type: "run.updated",
        threadId: "t",
        occurredAt: now,
        payload: { ...run, status: "running" },
      },
      { type: "turn-item.updated", threadId: "t", occurredAt: now, payload: item },
      { type: "runtime-request.updated", threadId: "t", occurredAt: now, payload: request },
      { type: "checkpoint.captured", threadId: "t", occurredAt: now, payload: checkpoint },
    ];
    for (const event of events) expect(roundTrip(DomainEvent, event)).toEqual(event);
  });

  it("rejects a payload that does not match the event type", () => {
    expect(() =>
      Schema.decodeUnknownSync(DomainEvent)({
        type: "run.created",
        threadId: "t",
        occurredAt: now,
        payload: thread,
      }),
    ).toThrow();
  });
});

describe("ThreadStreamItem", () => {
  it("round-trips snapshot and event items", () => {
    const snapshot: ThreadStreamItem = {
      kind: "snapshot",
      snapshotSequence: 3,
      projection: {
        thread,
        runs: [run],
        turnItems: [item],
        runtimeRequests: [request],
        checkpoints: [checkpoint],
      },
      olderRuns: [{ runId: "r0", lead: { ...item, runId: "r0" }, reply: "earlier" }],
    };
    const event: ThreadStreamItem = {
      kind: "event",
      sequence: 4,
      event: { type: "run.updated", threadId: "t", occurredAt: now, payload: run },
    };
    expect(roundTrip(ThreadStreamItem, snapshot)).toEqual(snapshot);
    expect(roundTrip(ThreadStreamItem, event)).toEqual(event);
  });
});

describe("context management", () => {
  it("round-trips a compaction run, its item and the context usage on a thread", () => {
    const thread: Thread = {
      id: "t",
      projectId: "p",
      title: "x",
      cwd: "/w",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      contextWindow: 1_000_000,
      context: {
        used: 53_000,
        size: 200_000,
        cost: { amount: 0.1, currency: "USD" },
        agentId: "claude",
        nativeCompaction: true,
        autoCompacts: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    expect(roundTrip(Thread, thread)).toEqual(thread);
    const run: Run = {
      id: "r",
      threadId: "t",
      ordinal: 2,
      status: "queued",
      userItemId: "i",
      stopRequested: false,
      startedAt: null,
      completedAt: null,
      error: null,
      kind: "compact",
      compactTrigger: "manual",
      compactInstructions: "keep the plan",
    };
    expect(roundTrip(Run, run)).toEqual(run);
    const item: TurnItem = {
      id: "i",
      threadId: "t",
      runId: "r",
      ordinal: 3,
      type: "compaction",
      status: "completed",
      text: "summary",
      compaction: { trigger: "auto", mode: "native", tokensBefore: 150_000, tokensAfter: 32_000 },
      tool: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(roundTrip(TurnItem, item)).toEqual(item);
  });

  it("accepts 0 or 50–95 as the auto-compaction threshold", () => {
    const decode = Schema.decodeUnknownOption(AutoCompactPercent);
    expect([0, 50, 85, 95].map((n) => decode(n)._tag)).toEqual(["Some", "Some", "Some", "Some"]);
    expect([30, 96, 85.5, -1].map((n) => decode(n)._tag)).toEqual(["None", "None", "None", "None"]);
  });

  it("decodes legacy thread payloads that still contain previousAgentIds", () => {
    const decoded = Schema.decodeUnknownSync(Thread)({
      ...thread,
      agentId: "b",
      previousAgentIds: ["a"],
    });
    expect(decoded).toEqual({ ...thread, agentId: "b" });
  });
});

describe("usedAgentsFromRuns / recordUsedAgent", () => {
  it("tracks distinct non-compact visible runs in recency order, capped at 5", () => {
    const r = (
      agentId: string | undefined,
      extra: Partial<Pick<Run, "kind" | "status">> = {},
    ): Pick<Run, "agentId" | "kind" | "status"> => ({
      status: "completed",
      ...(agentId === undefined ? {} : { agentId }),
      ...extra,
    });
    expect(
      usedAgentsFromRuns([
        r(undefined),
        r("a"),
        r("b", { status: "queued" }),
        r("c", { status: "cancelled" }),
        r("d", { kind: "compact" }),
        r("b"),
        r("a"),
        r("c"),
        r("d"),
        r("e"),
        r("f"),
      ]),
    ).toEqual(["a", "c", "d", "e", "f"]);
    // 已经是最后一个时返回原引用
    const existing = ["a", "b"] as const;
    expect(recordUsedAgent(existing, r("b"))).toBe(existing);
  });
});
