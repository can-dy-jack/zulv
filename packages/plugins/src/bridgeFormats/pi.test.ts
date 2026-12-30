import { describe, expect, it } from "vite-plus/test";
import { toolHookInput } from "../toolHooks.ts";
import { piFormat, piProfile } from "./pi.ts";

const event = (hook: string, toolName: string, input: unknown, result?: unknown) => ({
  hook,
  sessionId: "s",
  cwd: "/w",
  toolName,
  toolCallId: "c1",
  input,
  ...(result === undefined ? {} : { result }),
});

describe("pi bridge format", () => {
  it("maps pi's tools, resolving relative paths against the session cwd", () => {
    expect(piProfile("bash", { command: "ls" }, "/w")).toEqual({
      name: "shell",
      input: { command: "ls" },
    });
    expect(piProfile("read", { path: "src/a.ts" }, "/w")).toEqual({
      name: "file.read",
      input: { path: "/w/src/a.ts" },
    });
    expect(piProfile("edit", { path: "/w/a.ts", edits: [] }, "/w")?.input).toEqual({
      operations: [{ kind: "edit", path: "/w/a.ts" }],
    });
    expect(piProfile("mcp__acme__search", { q: 1 }, "/w")).toEqual({
      name: "mcp",
      input: { name: "search", arguments: { q: 1 } },
    });
    expect(piProfile("grep", {}, "/w")).toBeUndefined();
  });

  it("gives pi a block result for a denial and nothing for allow", () => {
    const call = piFormat.parse(event("tool_call", "bash", { command: "rm -rf /" }))!;
    expect(toolHookInput(call).tool_profile).toEqual({
      name: "shell",
      input: { command: "rm -rf /" },
    });
    expect(JSON.parse(piFormat.render(call, { kind: "deny", reason: "no" }))).toEqual({
      block: true,
      reason: "no",
    });
    expect(piFormat.render(call, { kind: "allow" })).toBe("");
  });

  it("reads the shell exit code and file contents from results", () => {
    const shell = piFormat.parse(
      event(
        "tool_result",
        "bash",
        { command: "false" },
        {
          content: [{ type: "text", text: "x" }],
          structuredContent: { output: "x", exit_code: 1 },
          isError: true,
        },
      ),
    )!;
    expect(shell.profile?.result).toEqual({ output: "x", exit_code: 1 });
    const read = piFormat.parse(
      event(
        "tool_result",
        "read",
        { path: "a.png" },
        {
          content: [
            { type: "text", text: "t" },
            { type: "image", data: "AA==", mimeType: "image/png" },
          ],
        },
      ),
    )!;
    expect(read.profile?.result).toEqual({
      content: [
        { type: "text", text: "t" },
        { type: "binary", media_type: "image/png", data: "AA==" },
      ],
    });
    const failed = piFormat.parse(
      event(
        "tool_result",
        "write",
        { path: "a" },
        { content: [{ type: "text", text: "EACCES" }], isError: true },
      ),
    )!;
    expect(failed.profile?.result).toEqual({ error: "EACCES" });
    expect(JSON.parse(piFormat.render(failed, { kind: "context", context: "c" }))).toEqual({
      appendText: "c",
    });
  });
});
