import { describe, expect, it } from "vite-plus/test";
import { subagentInfo, subagentLaunch } from "./acpSubagent.ts";

describe("subagentInfo", () => {
  it("recognizes Claude's Agent and Task launches", () => {
    expect(subagentInfo({ claudeCode: { toolName: "Agent" } })).toEqual({ subagent: true });
    expect(subagentInfo({ claudeCode: { toolName: "Task" } })).toEqual({ subagent: true });
    expect(subagentInfo({ claudeCode: { toolName: "X", subagent: true } })).toEqual({
      subagent: true,
    });
  });

  it("reads the parent of a subagent's own tool call", () => {
    expect(subagentInfo({ claudeCode: { toolName: "Read", parentToolUseId: "toolu_1" } })).toEqual({
      parentId: "toolu_1",
    });
  });

  it("is empty for a plain tool call and null without a known extension", () => {
    expect(subagentInfo({ claudeCode: { toolName: "Bash" } })).toEqual({});
    expect(subagentInfo({ other: 1 })).toBeNull();
    expect(subagentInfo(null)).toBeNull();
    expect(subagentInfo("x")).toBeNull();
  });

  it("reads opencode's child session marker", () => {
    expect(
      subagentInfo({
        "opencode/child-session": { id: "ses_c", parentID: "ses_p", depth: 1, title: "Read a" },
      }),
    ).toEqual({ childSession: { id: "ses_c", title: "Read a" } });
    expect(subagentInfo({ "opencode/child-session": { id: "ses_c" } })).toEqual({
      childSession: { id: "ses_c" },
    });
    expect(subagentInfo({ "opencode/child-session": { title: "x" } })).toBeNull();
  });

  it("recognizes vibe-acp's subagent spawn card and nothing else", () => {
    // vibe-acp 3.2.3 源码:`_meta.effect_kind` 是 "subagent",工具名在 `_meta.tool_name`
    expect(
      subagentInfo({
        effect_kind: "subagent",
        tool_name: "agents.spawn",
        agent: "explore",
        task: "Read the auth code",
      }),
    ).toEqual({ subagent: true });
    expect(subagentInfo({ effect_kind: "subagent", tool_name: "subagent.spawn" })).toEqual({
      subagent: true,
    });
    expect(subagentInfo({ effect_kind: "subagent" })).toEqual({ subagent: true });
    // checkpoint 卡片也是 kind="think",但 `_meta` 里是 checkpoint_kind,不认
    expect(subagentInfo({ checkpoint_kind: "compaction" })).toBeNull();
    expect(subagentInfo({ effect_kind: "subagent", tool_name: "agents.list" })).toBeNull();
    expect(subagentInfo({ effect_kind: "tool", tool_name: "agents.spawn" })).toBeNull();
  });
});

describe("subagentLaunch", () => {
  it("recognizes opencode's subagent tool and the child session it reports on return", () => {
    expect(subagentLaunch({ name: "subagent", rawInput: {} })).toEqual({});
    expect(
      subagentLaunch({
        name: "subagent",
        rawInput: { agent: "general", description: "Read a", prompt: "..." },
        rawOutput: { metadata: { sessionID: "ses_c", status: "running" } },
      }),
    ).toEqual({ description: "Read a", childSession: "ses_c" });
    expect(subagentLaunch({ name: "task", rawInput: { description: "Old" } })).toEqual({
      description: "Old",
    });
  });

  it("ignores other tools", () => {
    expect(subagentLaunch({ name: "read", rawInput: { description: "x" } })).toBeNull();
    expect(subagentLaunch({ rawInput: { description: "x" } })).toBeNull();
  });
});
