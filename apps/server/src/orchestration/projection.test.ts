import type { Run, RunStatus, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createCore, createThread } from "../../test/helpers.ts";
import { searchThread } from "../threads/search.ts";
import {
  applyEvent,
  loadProjection,
  loadRunItems,
  loadShell,
  loadThreadSnapshot,
} from "./projection.ts";

const now = "2026-01-01T00:00:00.000Z";

/** 造一段历史:每轮一条用户消息、一段思考、一条回复(回复长 `size` 字)。 */
function seed(
  turns: ReadonlyArray<{
    size?: number;
    status?: RunStatus;
    kind?: "compact";
    reply?: string;
    agentId?: string;
  }>,
) {
  const core = createCore();
  const { threadId } = createThread(core);
  let ordinal = 0;
  turns.forEach((turn, index) => {
    const runId = `r${index + 1}`;
    const run: Run = {
      id: runId,
      threadId,
      ordinal: index + 1,
      status: turn.status ?? "completed",
      userItemId: `u${index + 1}`,
      stopRequested: false,
      startedAt: now,
      completedAt: now,
      error: null,
      ...(turn.kind === undefined ? {} : { kind: turn.kind }),
      ...(turn.agentId === undefined ? {} : { agentId: turn.agentId }),
    };
    applyEvent(core.db, { type: "run.created", threadId, occurredAt: now, payload: run });
    const item = (id: string, type: TurnItem["type"], text: string): TurnItem => ({
      id,
      threadId,
      runId,
      ordinal: (ordinal += 1),
      type,
      status: "completed",
      text,
      tool: null,
      updatedAt: now,
    });
    const items = [
      item(
        `u${index + 1}`,
        turn.kind === "compact" ? "compaction" : "user_message",
        `ask ${index + 1}`,
      ),
      item(`t${index + 1}`, "reasoning", "thinking"),
      item(`a${index + 1}`, "assistant_message", turn.reply ?? "x".repeat(turn.size ?? 10)),
    ];
    for (const payload of items)
      applyEvent(core.db, { type: "turn-item.updated", threadId, occurredAt: now, payload });
  });
  return { db: core.db, threadId };
}

const runsOf = (items: ReadonlyArray<TurnItem>) => [...new Set(items.map((item) => item.runId))];

describe("loadThreadSnapshot", () => {
  it("短对话:条目全带上,没有 olderRuns", () => {
    const { db, threadId } = seed([{}, {}, {}]);
    const snapshot = loadThreadSnapshot(db, threadId)!;
    expect(snapshot.projection).toEqual(loadProjection(db, threadId));
    expect(snapshot.olderRuns).toEqual([]);
  });

  it("长对话:从末尾往前累计到预算,在 run 边界截断,更早的给摘要", () => {
    // 每轮约 3600 字符(回复 3000 + 三个条目的 JSON 字段)
    const { db, threadId } = seed(Array.from({ length: 6 }, () => ({ size: 3000 })));
    const snapshot = loadThreadSnapshot(db, threadId, 8000)!;
    expect(runsOf(snapshot.projection.turnItems)).toEqual(["r4", "r5", "r6"]);
    expect(snapshot.projection.turnItems).toHaveLength(9);
    expect(snapshot.projection.runs).toHaveLength(6);
    expect(snapshot.olderRuns.map((digest) => digest.runId)).toEqual(["r1", "r2", "r3"]);
    expect(snapshot.olderRuns[0]).toMatchObject({
      lead: { id: "u1", type: "user_message", text: "ask 1" },
      reply: "x".repeat(600),
    });
  });

  it("至少带一个 run;不从压缩 run 开头", () => {
    const big = seed([{ size: 10 }, { size: 5000 }]);
    expect(runsOf(loadThreadSnapshot(big.db, big.threadId, 100)!.projection.turnItems)).toEqual([
      "r2",
    ]);
    // 预算刚好停在压缩 run 上:再往前多带一个
    const compact = seed([{ size: 5000 }, { kind: "compact", size: 10 }, { size: 10 }]);
    const snapshot = loadThreadSnapshot(compact.db, compact.threadId, 700)!;
    expect(runsOf(snapshot.projection.turnItems)).toEqual(["r1", "r2", "r3"]);
  });

  it("摘要里的正文截断,回复为空时是空串", () => {
    const { db, threadId } = seed([{ reply: "  " }, { size: 5000 }]);
    const [digest] = loadThreadSnapshot(db, threadId, 100)!.olderRuns;
    expect(digest).toEqual({
      runId: "r1",
      lead: expect.objectContaining({ id: "u1", text: "ask 1" }),
      reply: "",
    });
  });
});

describe("loadRunItems", () => {
  it("按传入顺序取整个 run,累计到上限为止(至少一个),跳过不存在的", () => {
    const { db, threadId } = seed(Array.from({ length: 4 }, () => ({ size: 1000 })));
    const page = loadRunItems(db, threadId, ["r3", "missing", "r2", "r1"], 3500);
    expect(page.runIds).toEqual(["r3", "r2"]);
    expect(page.items.map((item) => item.id)).toEqual(["u2", "t2", "a2", "u3", "t3", "a3"]);
    expect(loadRunItems(db, threadId, ["r1"], 1).runIds).toEqual(["r1"]);
    expect(loadRunItems(db, "other", ["r1"])).toEqual({ items: [], runIds: [] });
  });

  it("快照加上分页取回的条目,和完整投影一致", () => {
    const { db, threadId } = seed(Array.from({ length: 5 }, () => ({ size: 1000 })));
    const snapshot = loadThreadSnapshot(db, threadId, 1500)!;
    const page = loadRunItems(
      db,
      threadId,
      snapshot.olderRuns.map((digest) => digest.runId),
    );
    expect([...page.items, ...snapshot.projection.turnItems]).toEqual(
      loadProjection(db, threadId)!.turnItems,
    );
  });
});

describe("searchThread", () => {
  it("在用户消息和回复里数命中,不区分大小写,按时间线顺序", () => {
    const { db, threadId } = seed([
      { reply: "Foo foo FOO" },
      { reply: "bar" },
      { reply: "it’s foo" },
    ]);
    expect(searchThread(db, threadId, "foo")).toEqual({
      hits: [
        { itemId: "a1", runId: "r1", ordinal: 3, count: 3 },
        { itemId: "a3", runId: "r3", ordinal: 9, count: 1 },
      ],
      truncated: false,
    });
    expect(searchThread(db, threadId, "it's").hits).toEqual([
      { itemId: "a3", runId: "r3", ordinal: 9, count: 1 },
    ]);
    expect(searchThread(db, threadId, "thinking").hits).toEqual([]);
    expect(searchThread(db, threadId, "ask").hits.map((hit) => hit.itemId)).toEqual([
      "u1",
      "u2",
      "u3",
    ]);
  });

  it("总数到上限为止", () => {
    const { db, threadId } = seed([{ reply: "a a a" }, { reply: "a a" }]);
    expect(searchThread(db, threadId, "a", 4)).toEqual({
      hits: [
        { itemId: "u1", runId: "r1", ordinal: 1, count: 1 },
        { itemId: "a1", runId: "r1", ordinal: 3, count: 3 },
      ],
      truncated: true,
    });
  });
});

describe("loadShell usedAgentIds", () => {
  it("derives usedAgentIds only from non-compact visible runs in recency order", () => {
    const { db, threadId } = seed([
      { agentId: "a" },
      { agentId: "b", kind: "compact" },
      { agentId: "c", status: "cancelled" },
      { agentId: "b" },
      { agentId: "a" },
    ]);
    // 即使线程当前选了 d,没跑过回合不算进去
    const current = loadProjection(db, threadId)!.thread;
    applyEvent(db, {
      type: "thread.agentChanged",
      threadId,
      occurredAt: now,
      payload: { ...current, agentId: "d" },
    });
    const entry = loadShell(db).threads.find((t) => t.thread.id === threadId)!;
    expect(entry.thread.agentId).toBe("d");
    expect(entry.usedAgentIds).toEqual(["b", "a"]);
  });
});
