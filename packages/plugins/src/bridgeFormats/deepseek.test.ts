import { describe, expect, it } from "vite-plus/test";
import { toolHookInput } from "../toolHooks.ts";
import { deepseekFormat, deepseekProfile } from "./deepseek.ts";

const event = (hook: string, toolName: string, input: unknown, result?: unknown) => ({
  hook,
  sessionId: "s",
  cwd: "/w",
  toolName,
  toolCallId: "c1",
  input,
  ...(result === undefined ? {} : { result }),
});

describe("DeepSeek bridge format", () => {
  it("maps dsh's tools, resolving relative paths against the session cwd", () => {
    expect(deepseekProfile("bash", { command: "ls", description: "List" }, "/w")).toEqual({
      name: "shell",
      input: { command: "ls" },
    });
    expect(deepseekProfile("read", { file_path: "src/a.ts" }, "/w")).toEqual({
      name: "file.read",
      input: { path: "/w/src/a.ts" },
    });
    expect(deepseekProfile("write", { file_path: "/w/b.ts", content: "" }, "/w")?.input).toEqual({
      operations: [{ kind: "write", path: "/w/b.ts" }],
    });
    expect(
      deepseekProfile(
        "apply_patch",
        { input: "*** Begin Patch\n*** Delete File: old.ts\n*** End Patch" },
        "/w",
      )?.input,
    ).toEqual({ operations: [{ kind: "delete", path: "/w/old.ts" }] });
    expect(deepseekProfile("mcp__a1_acme__search", { q: 1 }, "/w")).toEqual({
      name: "mcp",
      input: { name: "search", arguments: { q: 1 } },
    });
    expect(deepseekProfile("glob", {}, "/w")).toBeUndefined();
  });

  it("answers a denial with a block and nothing for allow", () => {
    const call = deepseekFormat.parse(event("tool_call", "bash", { command: "rm -rf /" }))!;
    expect(call.event).toBe("PreToolUse");
    expect(toolHookInput(call).tool_profile).toEqual({
      name: "shell",
      input: { command: "rm -rf /" },
    });
    expect(JSON.parse(deepseekFormat.render(call, { kind: "deny", reason: "no" }))).toEqual({
      block: true,
      reason: "no",
    });
    expect(deepseekFormat.render(call, { kind: "allow" })).toBe("");
  });

  it("reads the exit code and file lines from dsh's canonical results", () => {
    const shell = deepseekFormat.parse(
      event(
        "tool_result",
        "bash",
        { command: "false" },
        {
          isError: false,
          value: { cwd: "/w", exitCode: 1, stdout: { text: "x" }, stderr: { text: "y" } },
          content: [{ type: "text", text: "x" }],
        },
      ),
    )!;
    expect(shell.profile?.result).toEqual({ output: "xy", exit_code: 1 });

    const read = deepseekFormat.parse(
      event(
        "tool_result",
        "read",
        { file_path: "a.ts" },
        {
          isError: false,
          value: {
            path: "/w/a.ts",
            offset: 1,
            lines: [
              { number: 1, text: "a" },
              { number: 2, text: "b" },
            ],
            totalLines: 2,
          },
          content: [],
        },
      ),
    )!;
    expect(read.profile).toEqual({
      name: "file.read",
      input: { path: "/w/a.ts" },
      result: { content: [{ type: "text", text: "a\nb" }] },
    });

    const failed = deepseekFormat.parse(
      event(
        "tool_result",
        "edit",
        { file_path: "a.ts" },
        { isError: true, error: { message: "not found" }, content: [] },
      ),
    )!;
    expect(failed.profile?.result).toEqual({ error: "not found" });
    expect(JSON.parse(deepseekFormat.render(failed, { kind: "context", context: "c" }))).toEqual({
      appendText: "c",
    });
  });

  it("drops the profile when a backgrounded command has no exit code", () => {
    const call = deepseekFormat.parse(
      event(
        "tool_result",
        "bash",
        { command: "sleep 99" },
        { isError: false, value: "job-1", content: [] },
      ),
    )!;
    expect(call.profile).toBeUndefined();
  });
});
