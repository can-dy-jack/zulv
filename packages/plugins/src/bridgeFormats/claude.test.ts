import { describe, expect, it } from "vite-plus/test";
import { toolHookInput } from "../toolHooks.ts";
import { claudeFormat, claudeMcpTool, claudeProfile } from "./claude.ts";

const pre = (tool_name: string, tool_input: unknown) => ({
  session_id: "s1",
  cwd: "/w",
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input,
  tool_use_id: "t1",
});

describe("claude bridge format", () => {
  it("maps native tools to profiles", () => {
    expect(claudeProfile("Bash", { command: "npm test", timeout: 1 })).toEqual({
      name: "shell",
      input: { command: "npm test" },
    });
    expect(claudeProfile("Read", { file_path: "/w/a.ts" })).toEqual({
      name: "file.read",
      input: { path: "/w/a.ts" },
    });
    expect(claudeProfile("Read", { file_path: "a.ts" })).toBeUndefined();
    expect(claudeProfile("Edit", { file_path: "/w/a.ts", old_string: "a" })).toEqual({
      name: "file.modify",
      input: { operations: [{ kind: "edit", path: "/w/a.ts" }] },
    });
    expect(claudeProfile("Write", { file_path: "/w/b.ts" })?.input).toEqual({
      operations: [{ kind: "write", path: "/w/b.ts" }],
    });
    expect(claudeProfile("WebFetch", { url: "https://a.example", prompt: "x" })).toEqual({
      name: "web.fetch",
      input: { url: "https://a.example" },
    });
    expect(claudeProfile("WebSearch", { query: "q" })).toEqual({
      name: "web.search",
      input: { queries: ["q"] },
    });
    expect(claudeProfile("mcp__acme_docs__search", { q: 1 })).toEqual({
      name: "mcp",
      input: { name: "search", arguments: { q: 1 } },
    });
    expect(claudeProfile("Glob", { pattern: "*" })).toBeUndefined();
    expect(claudeMcpTool("mcp__x")).toBeNull();
  });

  it("builds the spec input for PreToolUse and renders decisions", () => {
    const call = claudeFormat.parse(pre("Bash", { command: "rm -rf /" }))!;
    expect(toolHookInput(call)).toEqual({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: "/w",
      tool_use_id: "t1",
      tool_name: "Bash",
      tool_input: { command: "rm -rf /" },
      tool_profile: { name: "shell", input: { command: "rm -rf /" } },
    });
    expect(JSON.parse(claudeFormat.render(call, { kind: "deny", reason: "no" }))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "no",
      },
    });
    expect(JSON.parse(claudeFormat.render(call, { kind: "allow" })).hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
    });
    expect(claudeFormat.render(call, { kind: "none" })).toBe("");
  });

  it("omits the shell profile on success (no exit code) and reads it from a failure", () => {
    const ok = claudeFormat.parse({
      ...pre("Bash", { command: "ls" }),
      hook_event_name: "PostToolUse",
      tool_response: { stdout: "a", stderr: "", interrupted: false },
    })!;
    expect(ok.profile).toBeUndefined();
    expect(toolHookInput(ok).tool_result).toEqual({ stdout: "a", stderr: "", interrupted: false });
    const failed = claudeFormat.parse({
      ...pre("Bash", { command: "false" }),
      hook_event_name: "PostToolUseFailure",
      error: "Exit code 1\noops",
    })!;
    expect(failed.event).toBe("PostToolUse");
    expect(toolHookInput(failed).tool_profile).toEqual({
      name: "shell",
      input: { command: "false" },
      result: { output: "oops", exit_code: 1 },
    });
    expect(JSON.parse(claudeFormat.render(failed, { kind: "context", context: "c" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: "c" },
    });
  });

  it("maps read, modify, fetch and MCP results", () => {
    const read = claudeFormat.parse({
      ...pre("Read", { file_path: "/w/a.md" }),
      hook_event_name: "PostToolUse",
      tool_response: { type: "text", file: { filePath: "/w/a.md", content: "# hi" } },
    })!;
    expect(read.profile?.result).toEqual({ content: [{ type: "text", text: "# hi" }] });
    const edit = claudeFormat.parse({
      ...pre("Edit", { file_path: "/w/a.md" }),
      hook_event_name: "PostToolUseFailure",
      error: "String not found",
    })!;
    expect(edit.profile?.result).toEqual({ error: "String not found" });
    const fetch = claudeFormat.parse({
      ...pre("WebFetch", { url: "https://a.example" }),
      hook_event_name: "PostToolUse",
      tool_response: { code: 404, result: "Not found" },
    })!;
    expect(fetch.profile?.result).toEqual({
      status_code: 404,
      content: [{ type: "text", text: "Not found" }],
    });
    const mcp = claudeFormat.parse({
      ...pre("mcp__s__t", {}),
      hook_event_name: "PostToolUse",
      tool_response: [{ type: "text", text: "r" }],
    })!;
    expect(mcp.profile?.result).toEqual({ content: [{ type: "text", text: "r" }] });
    expect(claudeFormat.parse({ hook_event_name: "Stop" })).toBeNull();
  });
});
