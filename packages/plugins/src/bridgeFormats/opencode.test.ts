import { describe, expect, it } from "vite-plus/test";
import { opencodeFormat, opencodeProfile, opencodeResult } from "./opencode.ts";

describe("opencode bridge format", () => {
  it("maps opencode 2 tools and skips Code Mode calls", () => {
    expect(opencodeProfile("shell", { command: "ls" }, "/w", false)).toEqual({
      name: "shell",
      input: { command: "ls" },
    });
    expect(opencodeProfile("read", { path: "a.ts" }, "/w", false)).toEqual({
      name: "file.read",
      input: { path: "/w/a.ts" },
    });
    expect(
      opencodeProfile(
        "patch",
        { patchText: "*** Begin Patch\n*** Add File: b.ts\n+x\n*** End Patch" },
        "/w",
        false,
      ),
    ).toEqual({ name: "file.modify", input: { operations: [{ kind: "write", path: "/w/b.ts" }] } });
    expect(opencodeProfile("webfetch", { url: "https://a.example" }, "/w", false)?.name).toBe(
      "web.fetch",
    );
    expect(opencodeProfile("websearch", { query: "q" }, "/w", false)?.input).toEqual({
      queries: ["q"],
    });
    expect(opencodeProfile("shell", { command: "ls" }, "/w", true)).toBeUndefined();
    expect(opencodeProfile("acme_search", {}, "/w", false)).toBeUndefined();
  });

  it("reads the shell exit code from metadata", () => {
    const shell = { name: "shell" as const, input: { command: "ls" } };
    expect(
      opencodeResult(shell, {
        status: "completed",
        result: { output: "a", metadata: { exitCode: 2 } },
      }),
    ).toEqual({
      output: "a",
      exit_code: 2,
    });
    expect(
      opencodeResult(shell, {
        status: "completed",
        result: { output: "a", metadata: { exitCode: null } },
      }),
    ).toBeUndefined();
    const write = { name: "file.modify" as const, input: { operations: [] } };
    expect(opencodeResult(write, { status: "error", error: { message: "denied" } })).toEqual({
      error: "denied",
    });
  });

  it("renders block, allow and context", () => {
    const call = opencodeFormat.parse({
      hook: "tool_call",
      toolName: "shell",
      input: { command: "x" },
      cwd: "/w",
    })!;
    expect(JSON.parse(opencodeFormat.render(call, { kind: "deny", reason: "no" }))).toEqual({
      block: true,
      reason: "no",
    });
    expect(JSON.parse(opencodeFormat.render(call, { kind: "allow" }))).toEqual({ allow: true });
    const post = opencodeFormat.parse({
      hook: "tool_result",
      toolName: "shell",
      input: {},
      cwd: "/w",
    })!;
    expect(JSON.parse(opencodeFormat.render(post, { kind: "context", context: "c" }))).toEqual({
      appendText: "c",
    });
  });
});
