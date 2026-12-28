import type { AgentInfo, AgentList, Checkpoint, Run, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { buildOutline, plainPreview, resolveOutlineResponder } from "./outline.ts";

const now = "2026-01-01T00:00:00.000Z";
let ordinal = 0;
const run = (id: string, overrides: Partial<Run> = {}): Run => ({
  id,
  threadId: "t",
  ordinal: (ordinal += 1),
  status: "completed",
  userItemId: `u-${id}`,
  stopRequested: false,
  startedAt: now,
  completedAt: now,
  error: null,
  ...overrides,
});
const item = (
  id: string,
  runId: string,
  type: TurnItem["type"],
  overrides: Partial<TurnItem> = {},
): TurnItem => ({
  id,
  threadId: "t",
  runId,
  ordinal: (ordinal += 1),
  type,
  status: "completed",
  text: id,
  tool: null,
  updatedAt: now,
  ...overrides,
});
const checkpoint = (runId: string, files: Checkpoint["files"]): Checkpoint => ({
  runId,
  threadId: "t",
  capturedAt: now,
  files,
});
const agent = (id: string, overrides: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name: id,
  kind: "acp",
  command: [id],
  builtin: true,
  source: "builtin",
  listed: true,
  envNames: [],
  installed: true,
  enabled: true,
  status: "ready",
  auth: "authenticated",
  version: null,
  checkedAt: null,
  capabilities: { approvals: true },
  models: [],
  favoriteModels: [],
  ...overrides,
});

describe("buildOutline", () => {
  it("每条用户消息一项,带最后一条回复、改动统计和这一轮的 responder", () => {
    const entries = buildOutline({
      runs: [run("r1", { agentId: "claude", modelId: "opus", thinkingLevel: "high" }), run("r2")],
      items: [
        item("u1", "r1", "user_message", { text: "修一下\n  登录   流程" }),
        item("a1", "r1", "assistant_message", { text: "先看看" }),
        item("t1", "r1", "tool_call"),
        item("a2", "r1", "assistant_message", { text: "## 完成\n改了 **两处**" }),
        item("a3", "r1", "assistant_message", { text: "  " }),
        item("u2", "r2", "user_message", { text: "再跑一次测试" }),
      ],
      checkpoints: [
        checkpoint("r1", [
          { path: "a.ts", additions: 3, deletions: 1 },
          { path: "b.ts", additions: 2, deletions: 0 },
        ]),
        checkpoint("r2", []),
      ],
    });
    expect(entries).toEqual([
      {
        id: "u1",
        runId: "r1",
        label: "修一下 登录 流程",
        attachments: 0,
        at: now,
        reply: "完成 改了 两处",
        status: "completed",
        responder: {
          agentId: "claude",
          modelId: "opus",
          defaultModelId: null,
          thinkingLevel: "high",
        },
        changes: { files: 2, additions: 5, deletions: 1 },
      },
      {
        id: "u2",
        runId: "r2",
        label: "再跑一次测试",
        attachments: 0,
        at: now,
        reply: "",
        status: "completed",
        responder: null,
        changes: null,
      },
    ]);
  });

  it("还没加载的 run 用快照里的摘要,和已加载的按 run 顺序排在一起并保留 responder", () => {
    const runs = [
      run("o1", { agentId: "codex", defaultModelId: "gpt-5.4", thinkingLevel: "xhigh" }),
      run("o2", { kind: "compact" }),
      run("o3"),
      run("n1", { agentId: "claude", modelId: "sonnet" }),
    ];
    const entries = buildOutline({
      runs,
      items: [item("un1", "n1", "user_message", { text: "新的" })],
      checkpoints: [checkpoint("o3", [{ path: "a.ts", additions: 1, deletions: 2 }])],
      olderRuns: [
        { runId: "o1", lead: item("uo1", "o1", "user_message", { text: "最早" }), reply: "**好**" },
        { runId: "o2", lead: item("co2", "o2", "compaction"), reply: "" },
        { runId: "o3", lead: item("uo3", "o3", "user_message", { text: "第二" }), reply: "" },
      ],
    });
    expect(
      entries.map(({ id, runId, label, reply, responder, changes }) => ({
        id,
        runId,
        label,
        reply,
        responder,
        changes,
      })),
    ).toEqual([
      {
        id: "uo1",
        runId: "o1",
        label: "最早",
        reply: "好",
        responder: {
          agentId: "codex",
          modelId: null,
          defaultModelId: "gpt-5.4",
          thinkingLevel: "xhigh",
        },
        changes: null,
      },
      {
        id: "uo3",
        runId: "o3",
        label: "第二",
        reply: "",
        responder: null,
        changes: { files: 1, additions: 1, deletions: 2 },
      },
      {
        id: "un1",
        runId: "n1",
        label: "新的",
        reply: "",
        responder: {
          agentId: "claude",
          modelId: "sonnet",
          defaultModelId: null,
          thinkingLevel: null,
        },
        changes: null,
      },
    ]);
  });

  it("只有图片的消息、进行中的回合", () => {
    const [entry] = buildOutline({
      runs: [run("r1", { status: "running", completedAt: null })],
      items: [
        item("u1", "r1", "user_message", {
          text: "",
          attachments: [{ id: "x", name: "a.png", mimeType: "image/png", size: 1 }],
        }),
      ],
      checkpoints: [],
    });
    expect(entry).toMatchObject({ label: "", attachments: 1, reply: "", status: "running" });
  });

  it("压缩的 run 不算", () => {
    const entries = buildOutline({
      runs: [run("r1", { kind: "compact" })],
      items: [item("u1", "r1", "user_message")],
      checkpoints: [],
    });
    expect(entries).toEqual([]);
  });

  it("很长的消息截断", () => {
    const [entry] = buildOutline({
      runs: [run("r1")],
      items: [item("u1", "r1", "user_message", { text: "字".repeat(300) })],
      checkpoints: [],
    });
    expect(entry!.label).toBe(`${"字".repeat(200)}…`);
  });
});

describe("plainPreview", () => {
  it("去掉代码围栏、表格和引用", () => {
    expect(
      plainPreview(
        "> 注意\n```ts\nconst a = 1;\n```\n| 名称 | 值 |\n| --- | :-: |\n| a | 1 |\n[链接](https://x)",
        400,
      ),
    ).toBe("注意 const a = 1; 名称 值 a 1 链接");
  });

  it("超长截断加省略号", () => {
    expect(plainPreview("abcdef", 3)).toBe("abc…");
  });
});

describe("resolveOutlineResponder", () => {
  const t = (key: string) => `<${key}>`;
  const list: AgentList = {
    defaultAgentId: "claude",
    agents: [
      agent("claude", {
        name: "Claude Code",
        color: "#d97757",
        models: [
          {
            id: "claude-opus-4-6",
            name: "Claude Opus 4.6",
            capabilities: {
              thinkingLevels: [{ id: "low" }, { id: "high" }, { id: "deep", name: "Deep" }],
            },
          },
        ],
        defaultModel: { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      }),
      agent("codex", {
        name: "Codex",
        base: "codex",
        color: "#3b82f6",
        account: { label: "personal@example.com" },
        models: [{ id: "gpt-5.4", name: "GPT-5.4" }],
      }),
      agent("codex-work", {
        name: "Codex",
        base: "codex",
        builtin: false,
        color: "#10b981",
        account: { label: "work@example.com" },
        models: [{ id: "gpt-5.4", name: "GPT-5.4" }],
      }),
    ],
  };

  it("解析显式模型名与标准/自定义思考强度,单实例不画多账号色点", () => {
    expect(
      resolveOutlineResponder(
        {
          agentId: "claude",
          modelId: "claude-opus-4-6",
          defaultModelId: null,
          thinkingLevel: "high",
        },
        list,
        t,
      ),
    ).toMatchObject({
      agentLabel: "Claude Code",
      instanceColor: undefined,
      modelLabel: "Claude Opus 4.6",
      levelLabel: "<thinking.level.high>",
    });

    expect(
      resolveOutlineResponder(
        {
          agentId: "claude",
          modelId: "claude-opus-4-6",
          defaultModelId: null,
          thinkingLevel: "deep",
        },
        list,
        t,
      ),
    ).toMatchObject({
      modelLabel: "Claude Opus 4.6",
      levelLabel: "Deep",
    });
  });

  it("使用默认模型时优先取会话上报的 defaultModelId,未知时回退到默认模型文案", () => {
    expect(
      resolveOutlineResponder(
        {
          agentId: "claude",
          modelId: null,
          defaultModelId: "claude-sonnet-4-6",
          thinkingLevel: null,
        },
        list,
        t,
      ),
    ).toMatchObject({
      agentLabel: "Claude Code",
      modelLabel: "Claude Sonnet 4.6",
      levelLabel: null,
    });

    expect(
      resolveOutlineResponder(
        {
          agentId: "claude",
          modelId: null,
          defaultModelId: null,
          thinkingLevel: null,
        },
        list,
        t,
      ),
    ).toMatchObject({
      agentLabel: "Claude Code",
      modelLabel: "<model.default>",
      levelLabel: null,
    });
  });

  it("同品牌多账号重名时附带账号标识并保留实例色,已移除的 Provider 回退到 agentId", () => {
    expect(
      resolveOutlineResponder(
        {
          agentId: "codex-work",
          modelId: "gpt-5.4",
          defaultModelId: null,
          thinkingLevel: "xhigh",
        },
        list,
        t,
      ),
    ).toMatchObject({
      agentLabel: "Codex (work@example.com)",
      instanceColor: "#10b981",
      modelLabel: "GPT-5.4",
      levelLabel: "<thinking.level.xhigh>",
    });

    expect(
      resolveOutlineResponder(
        {
          agentId: "removed-agent",
          modelId: "custom-model",
          defaultModelId: null,
          thinkingLevel: null,
        },
        list,
        t,
      ),
    ).toMatchObject({
      agentLabel: "removed-agent",
      instanceColor: undefined,
      modelLabel: "custom-model",
      levelLabel: null,
    });
  });
});
