import { posix, win32 } from "node:path";
import { isRecord } from "../spec.ts";
import {
  stringField,
  type BridgeFormat,
  type ToolHookCall,
  type ToolProfile,
} from "../toolHooks.ts";
import { applyPatchOperations } from "./codex.ts";
import { claudeMcpTool } from "./claude.ts";

// DeepSeek Harness(deepseek-acp):hook 走 zulv 写的 Cordis 插件(`DEEPSEEK_ACP_PLUGINS` 挂载),它在
// `tools/pre-execute` / `tools/post-execute` 里把调用交过来,形状和 pi 的扩展一样
// `{ hook, sessionId, cwd, toolName, toolCallId, input, result? }`,`result` 是 dsh 的规范结果
// `{ isError, value, content, error }`;回给插件的也一样:`{ block, reason }` 或 `{ appendText }`。
// 工具(dsh-tool-* 0.15.0 源码):`bash {command}`、`read {file_path}`、`write {file_path}`、
// `edit {file_path}`、`apply_patch {input}`(补丁格式同 Codex,路径相对会话目录);MCP 是
// `mcp__a<序号>_<服务>__<工具>`。权限确认在工具里面(沙箱升级),allow 什么都不用做。

const resolvePath = (cwd: string, path: string): string => {
  const lib = /^[A-Za-z]:[\\/]/.test(cwd) ? win32 : posix;
  return lib.isAbsolute(path) ? lib.normalize(path) : lib.resolve(cwd, path);
};

export function deepseekProfile(
  toolName: string,
  input: unknown,
  cwd: string,
): ToolProfile | undefined {
  const mcp = claudeMcpTool(toolName);
  if (mcp !== null)
    return { name: "mcp", input: { name: mcp, arguments: isRecord(input) ? input : {} } };
  switch (toolName) {
    case "bash":
    case "pwsh": {
      const command = stringField(input, "command");
      return command === undefined ? undefined : { name: "shell", input: { command } };
    }
    case "read": {
      const path = stringField(input, "file_path");
      return path === undefined || cwd === ""
        ? undefined
        : { name: "file.read", input: { path: resolvePath(cwd, path) } };
    }
    case "write":
    case "edit": {
      const path = stringField(input, "file_path");
      return path === undefined || cwd === ""
        ? undefined
        : {
            name: "file.modify",
            input: {
              operations: [
                { kind: toolName === "write" ? "write" : "edit", path: resolvePath(cwd, path) },
              ],
            },
          };
    }
    case "apply_patch": {
      const patch = stringField(input, "input");
      if (patch === undefined || cwd === "") return undefined;
      const operations = applyPatchOperations(patch, cwd);
      return operations === null ? undefined : { name: "file.modify", input: { operations } };
    }
    default:
      return undefined;
  }
}

const errorText = (result: Record<string, unknown>): string => {
  const message = isRecord(result.error) ? result.error.message : undefined;
  if (typeof message === "string") return message;
  return Array.isArray(result.content)
    ? result.content
        .filter(
          (block): block is { type: "text"; text: string } =>
            isRecord(block) && block.type === "text" && typeof block.text === "string",
        )
        .map((block) => block.text)
        .join("\n")
    : "";
};

/** 结果画像(拿不准就是 undefined)。导出给测试。 */
export function deepseekResult(
  profile: ToolProfile | undefined,
  result: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (profile === undefined || !isRecord(result)) return undefined;
  const isError = result.isError === true;
  const value = result.value;
  switch (profile.name) {
    case "shell": {
      // `{ cwd, exitCode, stdout: { text }, stderr: { text }, … }`;转到后台的命令只有任务号,没有退出码
      if (isError || !isRecord(value) || !Number.isInteger(value.exitCode)) return undefined;
      const stdout = isRecord(value.stdout) ? value.stdout.text : undefined;
      const stderr = isRecord(value.stderr) ? value.stderr.text : undefined;
      if (typeof stdout !== "string" || typeof stderr !== "string") return undefined;
      return { output: stdout + stderr, exit_code: value.exitCode };
    }
    case "file.read": {
      if (isError) return { error: errorText(result) };
      // `{ path, offset, lines: [{ number, text }], totalLines }`
      if (!isRecord(value) || !Array.isArray(value.lines)) return undefined;
      const lines: string[] = [];
      for (const line of value.lines) {
        if (!isRecord(line) || typeof line.text !== "string") return undefined;
        lines.push(line.text);
      }
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
    case "file.modify":
      return isError ? { error: errorText(result) } : {};
    default:
      // MCP 的结果在 dsh 里已经转成它自己的形状,和 MCP 的 CallToolResult 对不上
      return undefined;
  }
}

export const deepseekFormat: BridgeFormat = {
  parse(native) {
    if (!isRecord(native)) return null;
    const hook = native.hook;
    const toolName = native.toolName;
    if ((hook !== "tool_call" && hook !== "tool_result") || typeof toolName !== "string")
      return null;
    const cwd = stringField(native, "cwd") ?? "";
    const profile = deepseekProfile(toolName, native.input, cwd);
    const post = hook === "tool_result";
    const result = post ? deepseekResult(profile, native.result) : undefined;
    const call: ToolHookCall = {
      event: post ? "PostToolUse" : "PreToolUse",
      nativeEvent: hook,
      sessionId: stringField(native, "sessionId") ?? "",
      cwd,
      toolUseId: stringField(native, "toolCallId") ?? "",
      toolName,
      toolInput: native.input,
      ...(post ? { toolResult: native.result } : {}),
      ...(profile === undefined
        ? {}
        : post
          ? result === undefined
            ? {}
            : { profile: { ...profile, result } }
          : { profile }),
    };
    return call;
  },

  render(call, verdict) {
    if (call.event === "PreToolUse")
      return verdict.kind === "deny" ? JSON.stringify({ block: true, reason: verdict.reason }) : "";
    return verdict.kind === "context" ? JSON.stringify({ appendText: verdict.context }) : "";
  },
};
