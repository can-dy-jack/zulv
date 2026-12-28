import type { Run, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildTimelineRows,
  formatDuration,
  partitionTimelineTurns,
  rowRunId,
  runsRevealedByFind,
  sameRows,
  summarizeWork,
  thoughtPreview,
  type TimelineRow,
} from "./timelineRows.ts";

const now = "2026-01-01T00:00:00.000Z";
let ordinal = 0;
const run = (overrides: Partial<Run> = {}): Run => ({
  id: "r1",
  threadId: "t",
  ordinal: 1,
  status: "completed",
  userItemId: "u1",
  stopRequested: false,
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:01:03.000Z",
  error: null,
  ...overrides,
});
const item = (id: string, type: TurnItem["type"], overrides: Partial<TurnItem> = {}): TurnItem => ({
  id,
  threadId: "t",
  runId: "r1",
  ordinal: (ordinal += 1),
  type,
  status: "completed",
  text: id,
  tool: null,
  updatedAt: now,
  ...overrides,
});
const tool = (id: string, kind: string, overrides: Partial<TurnItem> = {}) =>
  item(id, "tool_call", { tool: { kind, nativeId: id }, ...overrides });

const rows = (
  items: TurnItem[],
  runs: Run[],
  options: {
    expandedRuns?: string[];
    expandedGroups?: string[];
    forkedFrom?: { threadId: string; title: string; throughOrdinal: number };
  } = {},
) =>
  buildTimelineRows({
    items,
    runs,
    checkpoints: [],
    expandedRuns: new Set(options.expandedRuns),
    expandedGroups: new Set(options.expandedGroups),
    forkedFrom: options.forkedFrom,
  });
const shape = (list: ReadonlyArray<TimelineRow>) =>
  list.map((row) =>
    row.kind === "work"
      ? `work(${row.entries.map((entry) => entry.id).join(",")}${row.live ? ",live" : ""}${row.active ? ",active" : ""})`
      : row.kind === "assistant"
        ? `assistant(${row.item.id}${row.meta ? ",meta" : ""}${row.checkpoint !== undefined ? ",checkpoint" : ""})`
        : row.kind === "user" || row.kind === "item"
          ? `${row.kind}(${row.item.id})`
          : row.kind,
  );

const turn = () => [
  item("u1", "user_message"),
  item("think", "reasoning"),
  tool("read", "read"),
  item("mid", "assistant_message"),
  tool("run", "execute"),
  item("final", "assistant_message"),
];

describe("buildTimelineRows", () => {
  it("正常结束的回合:用户消息下面一行收起,只留最后一条回复(带复制和时间)", () => {
    const list = rows(turn(), [run()]);
    expect(shape(list)).toEqual(["user(u1)", "fold", "assistant(final,meta)"]);
    expect(list[1]).toMatchObject({ kind: "fold", durationMs: 63_000, expanded: false });
  });

  it("展开收起的回合:按原样列出,连续的思考和工具合成一组", () => {
    expect(shape(rows(turn(), [run()], { expandedRuns: ["r1"] }))).toEqual([
      "user(u1)",
      "fold",
      "work(think,read)",
      "assistant(mid)",
      "work(run)",
      "assistant(final,meta)",
    ]);
  });

  it("失败、被停止的回合不收起;末尾加一行(被停止的带提示,都能重试)", () => {
    expect(shape(rows(turn(), [run({ status: "failed" })]))).toEqual([
      "user(u1)",
      "work(think,read)",
      "assistant(mid)",
      "work(run)",
      "assistant(final,meta)",
      "run-note",
    ]);
    expect(rows(turn(), [run({ status: "failed" })]).at(-1)).toMatchObject({
      kind: "run-note",
      runId: "r1",
      status: "failed",
      rewindable: true,
    });
    expect(shape(rows(turn(), [run({ status: "interrupted" })])).at(-1)).toBe("run-note");
  });

  it("回合里有错误条目时不收起", () => {
    const items = [...turn(), item("err", "error")];
    expect(shape(rows(items, [run()]))).not.toContain("fold");
  });

  it("没有中间过程时不需要收起行", () => {
    const items = [item("u1", "user_message"), item("final", "assistant_message")];
    expect(shape(rows(items, [run()]))).toEqual(["user(u1)", "assistant(final,meta)"]);
  });

  it("回复之后失败的工具调用不收起", () => {
    const items = [...turn(), tool("late", "execute", { status: "failed" })];
    expect(shape(rows(items, [run()]))).toEqual([
      "user(u1)",
      "fold",
      "assistant(final,meta)",
      "work(late)",
    ]);
  });

  it("进行中:用户消息下面是'工作中',末尾那组只显示最新一项并带扫光", () => {
    const items = [
      item("u1", "user_message"),
      tool("a", "read"),
      item("mid", "assistant_message"),
      tool("b", "read"),
      tool("c", "execute", { status: "running" }),
    ];
    expect(shape(rows(items, [run({ status: "running", completedAt: null })]))).toEqual([
      "user(u1)",
      "working",
      "work(a)",
      "assistant(mid)",
      "work(b,c,live,active)",
    ]);
  });

  it("进行中且末尾没有动静时加'思考中';还没内容的回复不占位", () => {
    const running = [run({ status: "running", completedAt: null })];
    expect(shape(rows([item("u1", "user_message")], running))).toEqual([
      "user(u1)",
      "working",
      "thinking",
    ]);
    const empty = item("reply", "assistant_message", { status: "running", text: "" });
    expect(shape(rows([item("u1", "user_message"), empty], running))).toEqual([
      "user(u1)",
      "working",
      "thinking",
    ]);
  });

  it("run 还在 starting:'思考中'行带 starting 标记,进入 running 后去掉", () => {
    const thinkingOf = (status: Run["status"]) =>
      rows([item("u1", "user_message")], [run({ status, completedAt: null })]).find(
        (row) => row.kind === "thinking",
      );
    expect(thinkingOf("starting")).toMatchObject({ kind: "thinking", starting: true });
    expect(thinkingOf("running")).toMatchObject({ kind: "thinking", starting: false });
  });
  it("正在流式输出的回复:不加'思考中',也不带复制", () => {
    const streaming = item("reply", "assistant_message", { status: "running", text: "hi" });
    expect(
      shape(rows([item("u1", "user_message"), streaming], [run({ status: "running" })])),
    ).toEqual(["user(u1)", "working", "assistant(reply)"]);
  });

  it("末尾那组最新一项失败了:不带扫光,后面接'思考中'", () => {
    const items = [item("u1", "user_message"), tool("a", "execute", { status: "failed" })];
    expect(shape(rows(items, [run({ status: "running" })]))).toEqual([
      "user(u1)",
      "working",
      "work(a,live)",
      "thinking",
    ]);
  });

  it("等审批时:没有扫光也没有'思考中'", () => {
    const items = [item("u1", "user_message"), tool("a", "edit", { status: "running" })];
    expect(shape(rows(items, [run({ status: "waiting" })]))).toEqual([
      "user(u1)",
      "working",
      "work(a,live)",
    ]);
  });

  it("压缩回合只显示压缩条目", () => {
    const compaction = item("c1", "compaction", { status: "running" });
    expect(
      shape(rows([compaction], [run({ status: "running", kind: "compact", userItemId: "c1" })])),
    ).toEqual(["item(c1)"]);
  });

  it("组的展开状态按组里第一项的 id 记", () => {
    const items = [item("u1", "user_message"), tool("a", "read"), tool("b", "read")];
    const list = rows(items, [run({ status: "failed" })], { expandedGroups: ["a"] });
    expect(list[1]).toMatchObject({ kind: "work", groupId: "a", expanded: true });
  });
});

describe("summarizeWork", () => {
  it("写操作优先,最多两类,其余合成'另外 N 个'", () => {
    const summary = summarizeWork([
      tool("r1", "read"),
      tool("s1", "search"),
      tool("x1", "execute"),
      tool("r2", "read"),
      tool("o1", "other"),
    ]);
    expect(summary.clauses).toEqual([
      { action: "read", count: 2 },
      { action: "command", count: 1 },
    ]);
    expect(summary.others).toBe(2);
  });

  it("改文件按标题去重计数", () => {
    const summary = summarizeWork([
      tool("e1", "edit", { text: "Edit a.ts" }),
      tool("e2", "edit", { text: "Edit a.ts" }),
      tool("e3", "delete", { text: "Delete b.ts" }),
    ]);
    expect(summary.clauses).toEqual([{ action: "edit", count: 2 }]);
    expect(summary.others).toBe(0);
  });

  it("只有思考时数思考段数,思考不算进工具摘要", () => {
    expect(summarizeWork([item("t1", "reasoning"), item("t2", "reasoning")])).toEqual({
      clauses: [],
      others: 0,
      thoughts: 2,
    });
    expect(summarizeWork([item("t1", "reasoning"), tool("r", "read")]).clauses).toEqual([
      { action: "read", count: 1 },
    ]);
  });
});

describe("换模型、换 Provider 的分隔线", () => {
  const second = (overrides: Partial<Run> = {}) =>
    run({ id: "r2", ordinal: 2, userItemId: "u2", ...overrides });
  const handoffNotice = (key: "session.handoff" | "session.handoffDelta") =>
    item("note", "notice", { runId: "r2", message: { key } });
  const secondTurn = (notice: TurnItem | null) => [
    item("u1", "user_message"),
    item("a1", "assistant_message"),
    item("u2", "user_message", { runId: "r2" }),
    ...(notice === null ? [] : [notice]),
    item("a2", "assistant_message", { runId: "r2" }),
  ];

  it("同一个 Provider 换了模型:用户消息上面多一行旧模型 → 新模型", () => {
    const list = rows(secondTurn(null), [
      run({ agentId: "pi", modelId: "a" }),
      second({ agentId: "pi", modelId: "b" }),
    ]);
    expect(list.find((row) => row.kind === "model-switch")).toMatchObject({
      from: { agentId: "pi", modelId: "a" },
      to: { agentId: "pi", modelId: "b" },
    });
    expect(shape(list).indexOf("model-switch")).toBe(shape(list).indexOf("user(u2)") - 1);
  });

  it("模型没变、旧的 run 没记录、换了 Provider:都不画模型分隔线", () => {
    const kinds = (runs: Run[]) => rows(secondTurn(null), runs).map((row) => row.kind);
    expect(kinds([run({ agentId: "pi" }), second({ agentId: "pi" })])).not.toContain(
      "model-switch",
    );
    expect(kinds([run(), second({ agentId: "pi", modelId: "b" })])).not.toContain("model-switch");
    expect(
      kinds([run({ agentId: "pi", modelId: "a" }), second({ agentId: "claude", modelId: "b" })]),
    ).not.toContain("model-switch");
  });

  it("换了 Provider 的交接提示画成带图标的交接行", () => {
    const list = rows(secondTurn(handoffNotice("session.handoff")), [
      run({ agentId: "pi", modelId: "a" }),
      second({ agentId: "claude" }),
    ]);
    expect(list.find((row) => row.kind === "handoff")).toMatchObject({
      from: { agentId: "pi", modelId: "a" },
      to: { agentId: "claude", modelId: null },
    });
    // 交接行既是提示又是分隔线:在新一轮的用户消息上面,原来的位置不再重复
    expect(shape(list)).toEqual([
      "user(u1)",
      "responder",
      "assistant(a1,meta)",
      "handoff",
      "user(u2)",
      "responder",
      "assistant(a2,meta)",
    ]);
    expect(
      rows(secondTurn(handoffNotice("session.handoffDelta")), [
        run({ agentId: "pi" }),
        second({ agentId: "claude" }),
      ]).map((row) => row.kind),
    ).toContain("handoff");
  });

  it("没换 Provider(会话丢了)或认不出来源时,交接提示仍是一行文字,且提在用户消息上面", () => {
    const sameProvider = rows(secondTurn(handoffNotice("session.handoff")), [
      run({ agentId: "pi" }),
      second({ agentId: "pi" }),
    ]);
    expect(shape(sameProvider)).toEqual([
      "user(u1)",
      "responder",
      "assistant(a1,meta)",
      "item(note)",
      "user(u2)",
      "responder",
      "assistant(a2,meta)",
    ]);
    const unknownSource = rows(secondTurn(handoffNotice("session.handoff")), [
      run(),
      second({ agentId: "claude" }),
    ]);
    expect(shape(unknownSource)).toEqual([
      "user(u1)",
      "assistant(a1,meta)",
      "item(note)",
      "user(u2)",
      "responder",
      "assistant(a2,meta)",
    ]);
  });

  it("恢复会话等其他系统提示同样提在新一轮用户消息上面,不落在'已工作/工作了'下面", () => {
    const resumed = item("resumed", "notice", {
      runId: "r2",
      message: { key: "session.resumed" },
    });
    const list = rows(
      [
        item("u1", "user_message"),
        item("a1", "assistant_message"),
        item("u2", "user_message", { runId: "r2" }),
        resumed,
        tool("read", "read", { runId: "r2", status: "running" }),
      ],
      [run({ agentId: "pi" }), second({ agentId: "pi", status: "running", completedAt: null })],
    );
    expect(shape(list)).toEqual([
      "user(u1)",
      "responder",
      "assistant(a1,meta)",
      "item(resumed)",
      "user(u2)",
      "responder",
      "working",
      "work(read,live,active)",
    ]);
  });

  it("agent 回合中途进出计划模式的提示留在原位", () => {
    const exited = item("exited", "notice", {
      runId: "r2",
      message: { key: "session.planExited" },
    });
    const list = rows(
      [
        item("u1", "user_message"),
        item("a1", "assistant_message"),
        item("u2", "user_message", { runId: "r2" }),
        item("a2", "assistant_message", { runId: "r2" }),
        exited,
        tool("read", "read", { runId: "r2", status: "running" }),
      ],
      [run({ agentId: "pi" }), second({ agentId: "pi", status: "running", completedAt: null })],
    );
    expect(shape(list).indexOf("item(exited)")).toBeGreaterThan(shape(list).indexOf("user(u2)"));
  });

  it("重试成功的提示随中间过程收起;截断提示留在回复后面", () => {
    const list = rows(
      [
        item("u1", "user_message"),
        item("retried", "notice", { message: { key: "run.retrySucceeded" } }),
        tool("read", "read"),
        item("final", "assistant_message"),
        item("cut", "notice", { message: { key: "run.outputLimit" } }),
      ],
      [run()],
    );
    expect(shape(list)).toEqual(["user(u1)", "fold", "assistant(final,meta)", "item(cut)"]);
  });
});

describe("回复顶部的 Provider/模型/强度标识", () => {
  it("run 记了 agent 才有,放在用户消息下面、'已工作/工作了'上面", () => {
    const list = rows(turn(), [
      run({ agentId: "claude", modelId: "sonnet", thinkingLevel: "high" }),
    ]);
    expect(shape(list)).toEqual(["user(u1)", "responder", "fold", "assistant(final,meta)"]);
    expect(list[1]).toMatchObject({
      kind: "responder",
      responder: {
        agentId: "claude",
        modelId: "sonnet",
        defaultModelId: null,
        thinkingLevel: "high",
      },
    });
    const running = run({ agentId: "pi", status: "running", completedAt: null });
    expect(shape(rows([item("u1", "user_message")], [running]))).toEqual([
      "user(u1)",
      "responder",
      "working",
      "thinking",
    ]);
  });

  it("用默认模型时带上会话报告的实际模型;旧 run、还没开始的 run、压缩回合没有", () => {
    const list = rows(
      [item("u1", "user_message"), item("final", "assistant_message")],
      [run({ agentId: "codex", defaultModelId: "gpt-5" })],
    );
    expect(list.find((row) => row.kind === "responder")).toMatchObject({
      responder: { agentId: "codex", modelId: null, defaultModelId: "gpt-5", thinkingLevel: null },
    });
    expect(shape(rows(turn(), [run()]))).not.toContain("responder");
    expect(
      shape(rows([item("u1", "user_message")], [run({ status: "queued", startedAt: null })])),
    ).not.toContain("responder");
    const compaction = item("c1", "compaction");
    expect(
      shape(rows([compaction], [run({ agentId: "pi", kind: "compact", userItemId: "c1" })])),
    ).toEqual(["item(c1)"]);
  });
});

describe("thoughtPreview", () => {
  it("取第一句并去掉 Markdown", () => {
    expect(thoughtPreview("Let me **check** the `config`. Then more.")).toBe(
      "Let me check the config.",
    );
    expect(thoughtPreview("先看看配置文件。然后再说")).toBe("先看看配置文件。");
  });

  it("有小标题时取最后一个", () => {
    expect(thoughtPreview("**Reading files**\n\nstuff\n\n**Planning edits**\n\nmore")).toBe(
      "Planning edits",
    );
  });
});

describe("formatDuration", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatDuration(45_400)).toBe("45s");
    expect(formatDuration(187_000)).toBe("3m 07s");
    expect(formatDuration(3_900_000)).toBe("1h 05m");
  });
});

describe("partitionTimelineTurns", () => {
  it("按用户消息切分轮次,保留前置系统条目并固定每轮 key", () => {
    expect(partitionTimelineTurns([])).toEqual([]);
    const built = rows(
      [
        item("sys", "notice"),
        item("u1", "user_message"),
        item("a1", "assistant_message", { text: "first" }),
        item("u2", "user_message", { runId: "r2" }),
      ],
      [
        run(),
        run({ id: "r2", ordinal: 2, status: "running", userItemId: "u2", completedAt: null }),
      ],
    );
    expect(
      partitionTimelineTurns(built).map((turn) => ({
        key: turn.key,
        startsWithUser: turn.startsWithUser,
        rows: shape(turn.rows),
      })),
    ).toEqual([
      { key: "turn:leading", startsWithUser: false, rows: ["item(sys)"] },
      { key: "turn:u1", startsWithUser: true, rows: ["user(u1)", "assistant(a1,meta)"] },
      { key: "turn:u2", startsWithUser: true, rows: ["user(u2)", "working", "thinking"] },
    ]);
  });
});

describe("回退和分支", () => {
  it("用户消息和回合最后一条回复可以回退;压缩回合不行", () => {
    const list = rows(turn(), [run()]);
    expect(list[0]).toMatchObject({ kind: "user", rewindable: true });
    expect(list.at(-1)).toMatchObject({ kind: "assistant", meta: true, rewindable: true });
    const compact = rows(
      [item("c1", "compaction", { runId: "rc" })],
      [run({ id: "rc", userItemId: "c1", kind: "compact", status: "failed" })],
    );
    expect(compact.some((row) => row.kind === "run-note")).toBe(false);
  });

  it("分支线程:复制过来的最后一轮之后画一条分支起点;没带历史时在最前面", () => {
    const items = [
      item("u1", "user_message"),
      item("a1", "assistant_message"),
      item("u2", "user_message", { runId: "r2" }),
      item("a2", "assistant_message", { runId: "r2" }),
    ];
    const runs = [run(), run({ id: "r2", ordinal: 2, userItemId: "u2" })];
    const fork = { threadId: "src", title: "源", throughOrdinal: 1 };
    expect(shape(rows(items, runs, { forkedFrom: fork }))).toEqual([
      "user(u1)",
      "assistant(a1,meta)",
      "fork-origin",
      "user(u2)",
      "assistant(a2,meta)",
    ]);
    expect(
      shape(rows(items.slice(2), runs.slice(1), { forkedFrom: { ...fork, throughOrdinal: 0 } })),
    ).toEqual(["fork-origin", "user(u2)", "assistant(a2,meta)"]);
    // 长对话只挂了后面一段:开头的分支起点不放
    expect(
      shape(
        buildTimelineRows({
          items: items.slice(2),
          runs: runs.slice(1),
          checkpoints: [],
          expandedRuns: new Set(),
          expandedGroups: new Set(),
          forkedFrom: { ...fork, throughOrdinal: 0 },
          atHistoryStart: false,
        }),
      ),
    ).toEqual(["user(u2)", "assistant(a2,meta)"]);
  });

  it("检查点有文件改动才显示,挂在最后一条回复上;没有文字回复时回退为独立行", () => {
    const items = [item("u1", "user_message"), item("a1", "assistant_message")];
    const build = (files: { path: string; additions: number; deletions: number }[]) =>
      shape(
        buildTimelineRows({
          items,
          runs: [run()],
          checkpoints: [{ runId: "r1", files } as never],
          expandedRuns: new Set(),
          expandedGroups: new Set(),
        }),
      );
    expect(build([])).toEqual(["user(u1)", "assistant(a1,meta)"]);
    // 有文字回复:检查点挂在回复上(渲染在文字和复制/时间工具行之间),不产生独立行
    expect(build([{ path: "a.ts", additions: 1, deletions: 0 }])).toEqual([
      "user(u1)",
      "assistant(a1,meta,checkpoint)",
    ]);
    // 没有文字回复(只有工具调用):回退为独立行
    const toolOnly = shape(
      buildTimelineRows({
        items: [item("u1", "user_message"), tool("t1", "read")],
        runs: [run()],
        checkpoints: [
          { runId: "r1", files: [{ path: "a.ts", additions: 1, deletions: 0 }] } as never,
        ],
        expandedRuns: new Set(),
        expandedGroups: new Set(),
      }),
    );
    expect(toolOnly).toEqual(["user(u1)", "work(t1)", "checkpoint"]);
  });
});

describe("runsRevealedByFind", () => {
  const revealed = (items: TurnItem[], runs: Run[], query: string) => [
    ...runsRevealedByFind({ items, runs, query }),
  ];

  it("收起的回合里中间回复命中时展开,不区分大小写", () => {
    const items = turn().map((entry) =>
      entry.id === "mid" ? { ...entry, text: "The Needle is here" } : entry,
    );
    expect(revealed(items, [run()], "needle")).toEqual(["r1"]);
  });

  it("只有最后一条回复或用户消息命中时不展开", () => {
    expect(revealed(turn(), [run()], "final")).toEqual([]);
    expect(revealed(turn(), [run()], "u1")).toEqual([]);
  });

  it("思考和工具调用不算", () => {
    expect(revealed(turn(), [run()], "think")).toEqual([]);
    expect(revealed(turn(), [run()], "read")).toEqual([]);
  });

  it("没收起的回合(进行中、失败)和空查找词不算", () => {
    expect(revealed(turn(), [run({ status: "running" })], "mid")).toEqual([]);
    expect(revealed(turn(), [run({ status: "failed" })], "mid")).toEqual([]);
    expect(revealed(turn(), [run()], "")).toEqual([]);
  });
});

describe("sameRows", () => {
  it("条目引用没变:重新推出来的行算同一份(工作组按元素比较)", () => {
    const items = turn();
    const runs = [run({ status: "running" })];
    expect(sameRows(rows(items, runs), rows(items, runs))).toBe(true);
    expect(sameRows(rows(items, [run()]), rows(items, [run()]))).toBe(true);
    // responder / 换模型的 from、to 每次都是现算的新对象
    const switched = [
      run({ id: "r0", ordinal: 1, agentId: "a", modelId: "m1", userItemId: "u0" }),
      run({ ordinal: 2, agentId: "a", modelId: "m2" }),
    ];
    const both = [item("u0", "user_message", { runId: "r0" }), ...items];
    expect(sameRows(rows(both, switched), rows(both, switched))).toBe(true);
  });

  it("某个条目换了引用、展开状态变了、多了一行:不一样", () => {
    const items = turn();
    const runs = [run({ status: "running" })];
    const changed = items.map((entry) =>
      entry.id === "read" ? { ...entry, status: "failed" as const } : entry,
    );
    expect(sameRows(rows(items, runs), rows(changed, runs))).toBe(false);
    expect(sameRows(rows(items, [run()]), rows(items, [run()], { expandedRuns: ["r1"] }))).toBe(
      false,
    );
    expect(sameRows(rows(items.slice(0, -1), runs), rows(items, runs))).toBe(false);
  });
});

describe("rowRunId", () => {
  it("每一行都认得出属于哪个 run", () => {
    const runs = [run({ status: "running", agentId: "a" })];
    const all = [
      ...rows(turn(), runs),
      ...rows(turn(), [run({ agentId: "a" })], { expandedRuns: ["r1"] }),
      ...rows(turn(), [run({ status: "interrupted" })]),
    ];
    expect(new Set(all.map((row) => row.kind)).size).toBeGreaterThan(6);
    expect(all.every((row) => rowRunId(row) === "r1")).toBe(true);
  });
});

describe("buildTimelineRows: 计划", () => {
  const entries = [
    { content: "读代码", priority: "high", status: "completed" },
    { content: "写测试", priority: "medium", status: "in_progress" },
  ] as const;

  it("待办清单和交上来的计划不跟着收起;只有最新那份待办是 latest", () => {
    const items = [
      item("u1", "user_message"),
      item("p1", "plan", { plan: { entries: [...entries] } }),
      tool("read2", "read"),
      tool("exit", "switch_mode", { proposedPlan: "# Plan" }),
      item("p2", "plan", { plan: { entries: [...entries] } }),
      item("final2", "assistant_message"),
    ];
    const list = rows(items, [run()]);
    expect(list.map((row) => row.kind)).toEqual([
      "user",
      "fold",
      "plan",
      "proposed-plan",
      "plan",
      "assistant",
    ]);
    expect(list.filter((row) => row.kind === "plan").map((row) => row.latest)).toEqual([
      false,
      true,
    ]);
    expect(list.find((row) => row.kind === "plan")).toMatchObject({ active: false });
  });

  it("进行中的回合:计划行把工作组隔开,带 active", () => {
    const items = [
      item("u1", "user_message"),
      tool("a", "read"),
      item("p", "plan", { plan: { entries: [...entries] } }),
      tool("b", "execute", { status: "running" }),
    ];
    const list = rows(items, [run({ status: "running", completedAt: null })]);
    expect(shape(list)).toEqual(["user(u1)", "working", "work(a)", "plan", "work(b,live,active)"]);
    expect(list.find((row) => row.kind === "plan")).toMatchObject({ active: true, latest: true });
    expect(rowRunId(list.find((row) => row.kind === "plan")!)).toBe("r1");
  });
});

describe("回合中插话", () => {
  const steeredTurn = () => [
    item("u1", "user_message"),
    tool("read", "read"),
    item("a1", "assistant_message"),
    item("u2", "user_message"),
    tool("edit", "edit"),
    item("a2", "assistant_message"),
  ];

  it("插进来的消息标成插话、不能回退", () => {
    const list = rows(steeredTurn(), [run()], { expandedRuns: ["r1"] });
    const users = list.filter((row) => row.kind === "user");
    expect(users.map((row) => [row.item.id, row.rewindable, row.steered])).toEqual([
      ["u1", true, false],
      ["u2", false, true],
    ]);
  });

  it("计划模式的回合只给开头那条消息打标签", () => {
    const users = rows(steeredTurn(), [run({ planMode: true })]).filter(
      (row) => row.kind === "user",
    );
    expect(users.map((row) => [row.item.id, row.planMode])).toEqual([
      ["u1", true],
      ["u2", false],
    ]);
  });

  it("收起时留着插话前面那条回复", () => {
    expect(shape(rows(steeredTurn(), [run()]))).toEqual([
      "user(u1)",
      "fold",
      "assistant(a1)",
      "user(u2)",
      "assistant(a2,meta)",
    ]);
  });
});
