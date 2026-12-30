import { describe, expect, it } from "vite-plus/test";
import { toolHookInput } from "../toolHooks.ts";
import { applyPatchOperations, codexFormat, codexProfile } from "./codex.ts";

const native = (event: string, tool: string, input: unknown, extra: object = {}) => ({
  session_id: "s",
  cwd: "/w",
  hook_event_name: event,
  turn_id: "turn",
  tool_name: tool,
  tool_use_id: "call_1",
  tool_input: input,
  ...extra,
});

describe("codex bridge format", () => {
  it("reads apply_patch headers as file operations", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: src/new.ts",
      "+x",
      "*** Update File: /w/src/old.ts",
      "*** Move to: src/renamed.ts",
      "@@",
      "-a",
      "+b",
      "*** Delete File: ../gone.ts",
      "*** End Patch",
    ].join("\n");
    expect(applyPatchOperations(patch, "/w")).toEqual([
      { kind: "write", path: "/w/src/new.ts" },
      { kind: "edit", path: "/w/src/old.ts" },
      { kind: "move", from: "/w/src/old.ts", to: "/w/src/renamed.ts" },
      { kind: "delete", path: "/gone.ts" },
    ]);
    expect(applyPatchOperations("not a patch", "/w")).toBeNull();
  });

  it("maps Bash, apply_patch and MCP", () => {
    expect(codexProfile("Bash", { command: "ls" }, "/w")).toEqual({
      name: "shell",
      input: { command: "ls" },
    });
    expect(codexProfile("mcp__fs__read", { path: "a" }, "/w")).toEqual({
      name: "mcp",
      input: { name: "read", arguments: { path: "a" } },
    });
    expect(codexProfile("view_image", { path: "/a.png" }, "/w")).toBeUndefined();
  });

  it("denies in PreToolUse and approves only through PermissionRequest", () => {
    const pre = codexFormat.parse(native("PreToolUse", "Bash", { command: "rm -rf /" }))!;
    expect(toolHookInput(pre).tool_profile).toEqual({
      name: "shell",
      input: { command: "rm -rf /" },
    });
    expect(
      JSON.parse(codexFormat.render(pre, { kind: "deny", reason: "no" })).hookSpecificOutput,
    ).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "no",
    });
    // Codex 把单独的 allow 当成 hook 失败:这里不表态,留给 PermissionRequest
    expect(codexFormat.render(pre, { kind: "allow" })).toBe("");
    const ask = codexFormat.parse(native("PermissionRequest", "Bash", { command: "mkdir x" }))!;
    expect(ask.permissionOnly).toBe(true);
    expect(JSON.parse(codexFormat.render(ask, { kind: "allow" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
    expect(codexFormat.render(ask, { kind: "none" })).toBe("");
  });

  it("adds PostToolUse context and keeps MCP results, but no shell result without an exit code", () => {
    const shell = codexFormat.parse(
      native("PostToolUse", "Bash", { command: "ls" }, { tool_response: "a\nb" }),
    )!;
    expect(shell.profile).toBeUndefined();
    expect(toolHookInput(shell).tool_result).toBe("a\nb");
    const mcp = codexFormat.parse(
      native(
        "PostToolUse",
        "mcp__s__t",
        {},
        { tool_response: { content: [{ type: "text", text: "r" }] } },
      ),
    )!;
    expect(mcp.profile?.result).toEqual({ content: [{ type: "text", text: "r" }] });
    expect(JSON.parse(codexFormat.render(mcp, { kind: "context", context: "c" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "c" },
    });
    expect(codexFormat.parse(native("Stop", "x", {}))).toBeNull();
  });
});
