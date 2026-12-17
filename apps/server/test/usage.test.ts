import type { ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { getThread } from "../src/orchestration/projection.ts";
import { recordTurnUsage } from "../src/usage/recorder.ts";
import {
  FAKE_AGENT,
  createThread,
  fakeAgentAdapter,
  id,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(flags: string[]) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...flags])),
  });
  cores.push(core);
  return core;
}

const idle = (p: ThreadProjection) =>
  p.runs.length > 0 &&
  p.runs.every((r) => !["starting", "running", "waiting", "queued"].includes(r.status));

const rows = (core: Core) =>
  core.db.prepare("SELECT * FROM usage_records ORDER BY recorded_at").all() as Array<
    Record<string, unknown>
  >;

const range = () => ({ from: 0, to: Date.now() + 1000, tzOffsetMinutes: 0 });

describe("usage statistics (fake ACP agent)", () => {
  it("records the token usage of a finished turn and summarizes it", async () => {
    const core = start(["--turn-usage"]);
    const { threadId, project } = createThread(core);
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, idle);

    expect(rows(core)).toMatchObject([
      {
        run_id: command.runId,
        thread_id: threadId,
        project_id: project.id,
        run_kind: "message",
        model_id: "fake-fast",
        input: 603,
        cache_read: 72_448,
        cache_write: 0,
        output: 492,
        reasoning: 324,
        cost_usd: null,
      },
    ]);

    const summary = core.usage.summary(range());
    expect(summary.totals).toMatchObject({ turns: 1, totalTokens: 73_543, reasoning: 324 });
    // fake-model 没有价目:不按 0 计
    expect(summary.totals.costUsd).toBe(0);
    expect(summary.totals.unpricedTokens).toBe(73_543);
    expect(summary.byProject).toMatchObject([{ key: project.id, turns: 1 }]);
    expect(summary.filters.projects).toEqual([
      { id: project.id, name: project.name, removed: false },
    ]);
    expect(summary.coverage.first).not.toBeNull();
    expect(core.usage.summary({ ...range(), agentIds: ["nobody"] }).totals.turns).toBe(0);
  });

  it("records nothing when the agent does not report usage", async () => {
    const core = start([]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    expect(rows(core)).toEqual([]);
    expect(core.usage.summary(range()).coverage).toEqual({ first: null, last: null });
  });

  it("keeps the records after the thread is deleted", async () => {
    const core = start(["--turn-usage"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(getThread(core.db, threadId)).toBeNull();
    expect(rows(core)).toHaveLength(1);
    expect(core.usage.summary(range()).totals.turns).toBe(1);
  });
});

describe("recordTurnUsage", () => {
  const tokens = { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 1 };
  const event = { type: "turn.usage", runId: "ghost", tokens } as const;

  it("is idempotent per run and falls back to the session's agent when the run is unknown", () => {
    const core = start([]);
    recordTurnUsage(core.db, "gone", "codex", event, () => 1);
    recordTurnUsage(core.db, "gone", "codex", event, () => 2);
    expect(rows(core)).toMatchObject([
      { run_id: "ghost", agent_id: "codex", project_id: null, model_id: null, recorded_at: 1 },
    ]);
  });

  it("never throws, so a broken statistics table cannot hurt a turn", () => {
    const core = start([]);
    core.db.exec("DROP TABLE usage_records");
    expect(() => recordTurnUsage(core.db, "t", "a", event)).not.toThrow();
  });
});
