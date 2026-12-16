import { describe, expect, it } from "vite-plus/test";
import { subagentInfo } from "./acpSubagent.ts";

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
});
