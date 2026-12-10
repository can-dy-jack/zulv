import type { Command, ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import {
  FAKE_AGENT,
  createThread,
  fakeAgentAdapter,
  fakePiAdapter,
  id,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(flags: string[], autoCompactPercent = 0) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...flags])),
  });
  updateServerSettings(core.db, { responseStreaming: "realtime", autoCompactPercent });
  cores.push(core);
  return core;
}

const idle = (p: ThreadProjection) =>
  p.runs.length > 0 &&
  p.runs.every((r) => !["starting", "running", "waiting", "queued"].includes(r.status));

const compactCommand = (threadId: string, instructions?: string) =>
  ({
    type: "thread.compact",
    commandId: id("cmd"),
    threadId,
    runId: id("run"),
    itemId: id("item"),
    ...(instructions === undefined ? {} : { instructions }),
  }) satisfies Command;

describe("context management (fake ACP agent)", () => {
  it("records the usage the agent reports, and compacts natively with /compact", async () => {
    const core = start(["--usage", "--compact"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    let projection = await waitForProjection(core, threadId, idle);
    expect(projection.thread.context).toMatchObject({
      size: 200_000,
      nativeCompaction: true,
      autoCompacts: true,
      cost: { currency: "USD" },
    });
    const before = projection.thread.context!.used;
    expect(before).toBeGreaterThan(1000);

    const compact = compactCommand(threadId, "keep the plan");
    core.sink.dispatch(compact);
    projection = await waitForProjection(
      core,
      threadId,
      (p) => idle(p) && p.runs.length === 2 && p.thread.context?.used === 500,
    );
    expect(projection.runs[1]).toMatchObject({ kind: "compact", status: "completed" });
    expect(projection.turnItems.filter((item) => item.runId === compact.runId)).toMatchObject([
      {
        type: "compaction",
        status: "completed",
        text: "Fake summary (keep the plan)",
        compaction: { mode: "native", trigger: "manual" },
      },
    ]);

    // 原生压缩不重开会话:下一回合接着用同一个会话,不交接
    core.sink.dispatch(messageCommand(threadId, "next"));
    projection = await waitForProjection(core, threadId, (p) => idle(p) && p.runs.length === 3);
    expect(projection.turnItems.some((item) => item.type === "notice")).toBe(false);
  });

  it("falls back to a summary and a fresh session for an agent that cannot compact", async () => {
    const core = start(["--usage"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "remember the word banana"));
    await waitForProjection(core, threadId, idle);

    const compact = compactCommand(threadId);
    core.sink.dispatch(compact);
    let projection = await waitForProjection(
      core,
      threadId,
      (p) => idle(p) && p.runs.length === 2 && p.thread.context === undefined,
    );
    const summary = projection.turnItems.find((item) => item.runId === compact.runId);
    expect(summary).toMatchObject({
      type: "compaction",
      status: "completed",
      compaction: { mode: "fallback" },
    });
    expect(summary!.text).toContain("## Summary");
    // 摘要不当作回复
    expect(
      projection.turnItems.filter(
        (item) => item.runId === compact.runId && item.type === "assistant_message",
      ),
    ).toEqual([]);

    // 下一回合是新会话,交接里带着摘要
    core.sink.dispatch(messageCommand(threadId, "what was the word"));
    projection = await waitForProjection(core, threadId, (p) => idle(p) && p.runs.length === 3);
    const third = projection.runs[2]!.id;
    expect(
      projection.turnItems.find((item) => item.runId === third && item.type === "notice")?.message,
    ).toEqual({ key: "session.compacted" });
    const reply = projection.turnItems.find(
      (item) => item.runId === third && item.type === "assistant_message",
    );
    expect(reply?.text).toContain("Summary of the earlier conversation:");
    expect(reply?.text).not.toContain("banana");
  });

  it("compacts automatically past the threshold for an agent that does not compact itself", async () => {
    const core = start(["--usage"], 50);
    const { threadId } = createThread(core);
    // 用量按字数涨:一条很长的消息就过半
    core.sink.dispatch(messageCommand(threadId, "x".repeat(420_000)));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => idle(p) && p.runs.some((run) => run.kind === "compact"),
      20_000,
    );
    expect(projection.runs.find((run) => run.kind === "compact")).toMatchObject({
      compactTrigger: "auto",
      status: "completed",
    });
  }, 30_000);

  it("applies the thread's context size to the session before each turn", async () => {
    const core = start(["--usage", "--context"]);
    const { threadId } = createThread(core);
    core.sink.dispatch({
      type: "thread.setContextWindow",
      commandId: id("cmd"),
      threadId,
      contextWindow: 1_000_000,
    });
    core.sink.dispatch(messageCommand(threadId, "hello"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => idle(p) && p.thread.context !== undefined,
    );
    expect(projection.thread.context?.size).toBe(1_000_000);
  });
});

describe("context management (fake pi)", () => {
  it("reads the usage from the session stats and compacts with the compact command", async () => {
    const core = startCore({ dbPath: ":memory:", agents: singleAgent(fakePiAdapter()) });
    updateServerSettings(core.db, { responseStreaming: "realtime" });
    cores.push(core);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello pi"));
    let projection = await waitForProjection(
      core,
      threadId,
      (p) => idle(p) && p.thread.context !== undefined,
    );
    expect(projection.thread.context).toMatchObject({
      size: 200_000,
      nativeCompaction: true,
      autoCompacts: true,
      cost: { currency: "USD" },
    });

    const compact = compactCommand(threadId, "keep the plan");
    core.sink.dispatch(compact);
    projection = await waitForProjection(
      core,
      threadId,
      (p) => idle(p) && p.runs.length === 2 && p.thread.context?.used === 300,
    );
    expect(projection.turnItems.filter((item) => item.runId === compact.runId)).toMatchObject([
      {
        type: "compaction",
        status: "completed",
        text: "pi summary (keep the plan)",
        compaction: { mode: "native", trigger: "manual", tokensAfter: 300 },
      },
    ]);
  });
});
