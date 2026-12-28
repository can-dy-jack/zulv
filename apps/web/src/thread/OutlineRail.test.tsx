import type { AgentList } from "@zulv/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import "../i18n/index.ts";
import { OutlinePreview } from "./OutlineRail.tsx";
import type { OutlineEntry } from "./outline.ts";

const agents: AgentList = {
  defaultAgentId: "claude",
  agents: [
    {
      id: "claude",
      name: "Claude Code",
      kind: "acp",
      command: ["claude-agent-acp"],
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
      models: [{ id: "claude-opus-4-6", name: "Claude Opus 4.6" }],
      favoriteModels: [],
    },
  ],
};

const baseEntry: OutlineEntry = {
  id: "u1",
  runId: "r1",
  label: "修一下登录流程",
  attachments: 0,
  at: "2026-12-19T01:59:00.000Z",
  reply: "已经修好并补上测试。",
  status: "completed",
  responder: {
    agentId: "claude",
    modelId: "claude-opus-4-6",
    defaultModelId: null,
    thinkingLevel: "high",
  },
  changes: { files: 2, additions: 5, deletions: 1 },
};

describe("OutlinePreview", () => {
  it("展示这一轮的提供商、模型和思考强度", () => {
    const html = renderToStaticMarkup(
      <OutlinePreview entry={baseEntry} position={1} total={4} agents={agents} />,
    );
    expect(html).toContain("data-outline-responder");
    expect(html).toContain("Claude Code");
    expect(html).toContain("Claude Opus 4.6");
    expect(html).toContain("data-outline-thinking");
    expect(html).toContain('data-outline-status="completed"');
  });

  it("停止和失败的回合标出状态,没有 responder 时状态照样显示", () => {
    for (const status of ["interrupted", "failed"] as const) {
      const html = renderToStaticMarkup(
        <OutlinePreview
          entry={{ ...baseEntry, status, responder: null }}
          position={1}
          total={4}
          agents={agents}
        />,
      );
      expect(html).toContain(`data-outline-status="${status}"`);
    }
  });

  it("没有思考强度或未记录 responder 时按需省略对应元素", () => {
    const withoutLevel = renderToStaticMarkup(
      <OutlinePreview
        entry={{
          ...baseEntry,
          responder: { ...baseEntry.responder!, thinkingLevel: null },
        }}
        position={2}
        total={4}
        agents={agents}
      />,
    );
    expect(withoutLevel).toContain("data-outline-responder");
    expect(withoutLevel).not.toContain("data-outline-thinking");

    const withoutResponder = renderToStaticMarkup(
      <OutlinePreview
        entry={{ ...baseEntry, responder: null }}
        position={3}
        total={4}
        agents={agents}
      />,
    );
    expect(withoutResponder).not.toContain("data-outline-responder");
  });
});
