import { describe, expect, it } from "vite-plus/test";
import { toolHookInput } from "../toolHooks.ts";
import { droidFormat, droidMcpTool, droidProfile } from "./droid.ts";

const pre = (tool_name: string, tool_input: unknown) => ({
  session_id: "s1",
  transcript_path: "/t/s1.jsonl",
  cwd: "/w",
  permission_mode: "auto-high",
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input,
});

const post = (tool_name: string, tool_input: unknown, tool_response: unknown) => ({
  ...pre(tool_name, tool_input),
  hook_event_name: "PostToolUse",
  tool_response,
});

describe("droid bridge format", () => {
  it("maps native tools to profiles", () => {
    expect(
      droidProfile("Execute", { command: "npm test", summary: "x", riskLevel: "low" }),
    ).toEqual({ name: "shell", input: { command: "npm test" } });
    expect(droidProfile("Read", { file_path: "/w/a.ts" })).toEqual({
      name: "file.read",
      input: { path: "/w/a.ts" },
    });
    expect(droidProfile("Read", { file_path: "a.ts" })).toBeUndefined();
    expect(droidProfile("Create", { file_path: "/w/b.ts", content: "x" })).toEqual({
      name: "file.modify",
      input: { operations: [{ kind: "write", path: "/w/b.ts" }] },
    });
    expect(droidProfile("Edit", { file_path: "/w/a.ts", old_str: "a", new_str: "b" })).toEqual({
      name: "file.modify",
      input: { operations: [{ kind: "edit", path: "/w/a.ts" }] },
    });
    expect(droidProfile("ApplyPatch", { patch: "..." })).toBeUndefined();
    expect(droidProfile("FetchUrl", { url: "https://a.example" })).toEqual({
      name: "web.fetch",
      input: { url: "https://a.example" },
    });
    expect(droidProfile("WebSearch", { query: "q" })).toEqual({
      name: "web.search",
      input: { queries: ["q"] },
    });
    expect(droidProfile("zulv___browser_open", { url: "x" })).toEqual({
      name: "mcp",
      input: { name: "browser_open", arguments: { url: "x" } },
    });
    expect(droidProfile("Glob", { patterns: ["*"] })).toBeUndefined();
    expect(droidMcpTool("zulv___")).toBeNull();
    expect(droidMcpTool("a___b")).toBe("b");
  });

  it("builds the spec input for PreToolUse and renders decisions", () => {
    const call = droidFormat.parse(pre("Execute", { command: "rm -rf /" }))!;
    expect(toolHookInput(call)).toEqual({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: "/w",
      tool_use_id: "",
      tool_name: "Execute",
      tool_input: { command: "rm -rf /" },
      tool_profile: { name: "shell", input: { command: "rm -rf /" } },
    });
    expect(JSON.parse(droidFormat.render(call, { kind: "deny", reason: "no" }))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "no",
      },
    });
    expect(JSON.parse(droidFormat.render(call, { kind: "allow" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
    });
    expect(droidFormat.render(call, { kind: "context", context: "x" })).toBe("");
  });

  it("maps PostToolUse results", () => {
    expect(droidFormat.parse(post("Read", { file_path: "/w/a.ts" }, "text\n"))?.profile).toEqual({
      name: "file.read",
      input: { path: "/w/a.ts" },
      result: { content: [{ type: "text", text: "text\n" }] },
    });
    expect(
      droidFormat.parse(
        post("Execute", { command: "echo hi" }, "hi\n\n\n[Process exited with code 0]"),
      )?.profile,
    ).toEqual({
      name: "shell",
      input: { command: "echo hi" },
      result: { output: "hi", exit_code: 0 },
    });
    expect(
      droidFormat.parse(
        post(
          "Create",
          { file_path: "/w/b.ts", content: "x" },
          '{"success":true,"file_path":"/w/b.ts"}',
        ),
      )?.profile,
    ).toEqual({
      name: "file.modify",
      input: { operations: [{ kind: "write", path: "/w/b.ts" }] },
      result: {},
    });
    const report = 'URL Content from: "https://a.example"\nStatus: 200\nMarkdown content:\n\nhi';
    expect(
      droidFormat.parse(post("FetchUrl", { url: "https://a.example" }, report))?.profile,
    ).toEqual({
      name: "web.fetch",
      input: { url: "https://a.example" },
      result: { status_code: 200, content: [{ type: "text", text: report }] },
    });
    // 结果形状不认识(没核对过、没有退出码标记、success 不是 true)就不给画像
    expect(
      droidFormat.parse(post("WebSearch", { query: "q" }, "results"))?.profile,
    ).toBeUndefined();
    expect(
      droidFormat.parse(post("Execute", { command: "x" }, "no marker"))?.profile,
    ).toBeUndefined();
    expect(
      droidFormat.parse(post("Edit", { file_path: "/w/a.ts" }, '{"success":false}'))?.profile,
    ).toBeUndefined();
  });

  it("renders PostToolUse context and deny", () => {
    const call = droidFormat.parse(post("Read", { file_path: "/w/a.ts" }, "text"))!;
    expect(JSON.parse(droidFormat.render(call, { kind: "context", context: "note" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "note" },
    });
    expect(JSON.parse(droidFormat.render(call, { kind: "deny", reason: "too late" }))).toEqual({
      decision: "block",
      reason: "too late",
    });
    expect(droidFormat.render(call, { kind: "allow" })).toBe("");
  });

  it("ignores events it does not bridge", () => {
    expect(
      droidFormat.parse({ ...pre("Read", {}), hook_event_name: "UserPromptSubmit" }),
    ).toBeNull();
    expect(droidFormat.parse({ hook_event_name: "PreToolUse" })).toBeNull();
    expect(droidFormat.parse("not json")).toBeNull();
  });
});
