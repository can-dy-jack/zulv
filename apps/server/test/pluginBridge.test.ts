import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { loadOrCreateToken } from "../src/api/auth.ts";
import { allowedOriginsFor } from "../src/api/origin.ts";
import { startWsServer, type WsServer } from "../src/api/ws.ts";
import { startCore, type Core } from "../src/core.ts";
import { createThread, fakeAgentAdapter, singleAgent, tempDir } from "./helpers.ts";

// PreToolUse / PostToolUse 的桥接(design.md §2.2):agent 的原生 hook 起 zulv 生成的桥接脚本,
// 它把原生输入交给回环接口 /plugin-hooks。这里不起真 agent,直接用 Claude 的输入形状跑桥接脚本。

let core: Core;
let server: WsServer;
afterEach(async () => {
  await server?.close();
  await core?.close();
});

const HOOK = `
import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
if (input.hook_event_name === "PreToolUse") {
  if (input.tool_profile?.name === "shell" && input.tool_profile.input.command.includes("rm -rf"))
    process.stdout.write(JSON.stringify({ decision: "deny", reason: "No rm -rf." }));
  else if (input.tool_profile?.name === "shell") process.stdout.write(JSON.stringify({ decision: "allow" }));
}
if (input.hook_event_name === "PostToolUse")
  process.stdout.write(JSON.stringify({ additional_context: "saw " + input.tool_profile?.name }));
`;

async function setup() {
  core = startCore({
    dbPath: ":memory:",
    pluginsRoot: tempDir("ade-plugins-"),
    agents: singleAgent(fakeAgentAdapter()),
  });
  server = await startWsServer({
    core,
    token: loadOrCreateToken(core.db),
    port: 0,
    allowedOrigins: allowedOriginsFor([]),
  });
  const dir = tempDir("ade-bridge-plugin-");
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
      name: "guard",
    }),
  );
  mkdirSync(join(dir, "skills/review"), { recursive: true });
  writeFileSync(
    join(dir, "skills/review/SKILL.md"),
    "---\nname: review\ndescription: Review.\n---\nBody\n",
  );
  writeFileSync(join(dir, "hook.mjs"), HOOK);
  writeFileSync(
    join(dir, "hooks.json"),
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json",
      hooks: {
        PreToolUse: [{ command: "node", args: ["${PLUGIN_ROOT}/hook.mjs"] }],
        PostToolUse: [{ command: "node", args: ["${PLUGIN_ROOT}/hook.mjs"] }],
      },
    }),
  );
  core.plugins.install((await core.plugins.preview({ kind: "directory", path: dir })).previewId);
}

/**
 * 按 Claude 的方式起桥接:命令是一行 shell,环境变量来自会话的 extras。要异步起:桥接会连回本进程里的服务端,
 * 同步等它会把事件循环卡死。
 */
function runBridge(command: string, env: Record<string, string>, input: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", command], { env: { ...process.env, ...env } });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}`))));
    child.stdin.end(JSON.stringify(input));
  });
}

const claudeInput = (event: string, tool: string, input: unknown, extra: object = {}) => ({
  session_id: "native-1",
  cwd: "/w",
  hook_event_name: event,
  tool_name: tool,
  tool_input: input,
  tool_use_id: "t1",
  ...extra,
});

describe("tool hook bridge (Claude format)", () => {
  it("delivers skills as a shim plugin and the bridge through Claude's settings", async () => {
    await setup();
    const { threadId, project } = createThread(core);
    const extras = (await core.plugins.sessionExtras({
      threadId,
      projectId: project.id,
      agentId: "claude",
      preset: "claude",
      toolHooks: core.hookEvents.hasToolHooks(project.id),
    }))!;
    const options = (extras.meta as { claudeCode: { options: Record<string, any> } }).claudeCode
      .options;
    const shim = options.plugins[0].path as string;
    expect(JSON.parse(readFileSync(join(shim, ".claude-plugin/plugin.json"), "utf8")).name).toBe(
      "zulv-guard",
    );
    expect(existsSync(join(shim, "skills/review/SKILL.md"))).toBe(true);
    const command = options.settings.hooks.PreToolUse[0].hooks[0].command as string;
    expect(Object.keys(options.settings.hooks)).toEqual([
      "PreToolUse",
      "PostToolUse",
      "PostToolUseFailure",
    ]);
    expect(extras.env?.ZULV_HOOK_TOKEN).toMatch(/^[0-9a-f]{64}$/);

    // 拒绝:Claude 的 permissionDecision
    const denied = JSON.parse(
      await runBridge(
        command,
        extras.env!,
        claudeInput("PreToolUse", "Bash", { command: "rm -rf /" }),
      ),
    );
    expect(denied.hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "No rm -rf.",
    });
    // allow 默认不生效:插件打开"允许自动放行"后才给 allow
    expect(
      await runBridge(command, extras.env!, claudeInput("PreToolUse", "Bash", { command: "ls" })),
    ).toBe("");
    core.plugins.setAutoApprove("guard", true);
    expect(
      JSON.parse(
        await runBridge(command, extras.env!, claudeInput("PreToolUse", "Bash", { command: "ls" })),
      ).hookSpecificOutput.permissionDecision,
    ).toBe("allow");
    // PostToolUse:补充上下文
    const post = JSON.parse(
      await runBridge(
        command,
        extras.env!,
        claudeInput(
          "PostToolUse",
          "Read",
          { file_path: "/w/a" },
          { tool_response: { type: "text", file: { content: "x" } } },
        ),
      ),
    );
    expect(post.hookSpecificOutput).toEqual({
      hookEventName: "PostToolUse",
      additionalContext: "saw file.read",
    });
    expect(core.plugins.hookRuns("guard").map((run) => run.event)).toContain("PostToolUse");

    // 会话结束令牌作废:桥接不表态
    core.plugins.revokeThread(threadId);
    expect(
      await runBridge(
        command,
        extras.env!,
        claudeInput("PreToolUse", "Bash", { command: "rm -rf /" }),
      ),
    ).toBe("");
  });

  it("does not hand Claude a bridge when no plugin has tool hooks, and rejects browser requests", async () => {
    await setup();
    const { threadId, project } = createThread(core);
    core.plugins.setProject("guard", project.id, false);
    expect(
      await core.plugins.sessionExtras({
        threadId,
        projectId: project.id,
        agentId: "claude",
        preset: "claude",
        toolHooks: false,
      }),
    ).toBeUndefined();
    const response = await fetch(`http://127.0.0.1:${server.port}/plugin-hooks`, {
      method: "POST",
      headers: { origin: "http://evil.example", authorization: "Bearer x" },
      body: "{}",
    });
    expect(response.status).toBe(403);
  });
});
