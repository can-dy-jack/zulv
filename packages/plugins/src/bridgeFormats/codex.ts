import { posix, win32 } from "node:path";
import { isRecord } from "../spec.ts";
import {
  stringField,
  type BridgeFormat,
  type ToolHookCall,
  type ToolProfile,
} from "../toolHooks.ts";
import { claudeMcpTool } from "./claude.ts";

// Codex(codex-acp)的原生 hook 格式(learn.chatgpt.com/docs/hooks;研究记录 g1 §2C):
// 输入 `{ session_id, cwd, hook_event_name, turn_id, tool_name, tool_use_id, tool_input, tool_response }`,
// Bash 和 apply_patch 的 `tool_input.command` 是命令 / 补丁正文;输出放在 `hookSpecificOutput` 里。
// PreToolUse 不认单独的 allow(会判成 hook 失败),放行要在 PermissionRequest(要弹确认时才触发)里给。

type FileOperation =
  | { readonly kind: "edit" | "write" | "delete"; readonly path: string }
  | { readonly kind: "move"; readonly from: string; readonly to: string };

/** 补丁里的路径按会话目录解开(补丁里有时是相对路径;工具自己的工作目录不在输入里)。 */
function resolvePath(cwd: string, path: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(cwd);
  const lib = windows ? win32 : posix;
  return lib.isAbsolute(path) ? lib.normalize(path) : lib.resolve(cwd, path);
}

/**
 * `apply_patch` 的补丁头 → `file.modify` 的操作:Add 是 write,Update 是 edit(带 Move to 再加一条 move),
 * Delete 是 delete。认不出任何一个文件头就是 null(不给画像)。导出给测试。
 */
export function applyPatchOperations(patch: string, cwd: string): FileOperation[] | null {
  const operations: FileOperation[] = [];
  let updating: string | null = null;
  for (const line of patch.split(/\r?\n/)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header !== null) {
      const path = resolvePath(cwd, header[2]!.trim());
      const kind = header[1] === "Add" ? "write" : header[1] === "Update" ? "edit" : "delete";
      operations.push({ kind, path });
      updating = kind === "edit" ? path : null;
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move !== null && updating !== null)
      operations.push({ kind: "move", from: updating, to: resolvePath(cwd, move[1]!.trim()) });
  }
  return operations.length === 0 ? null : operations;
}

/** 调用前的画像。只认 Bash、apply_patch 和 MCP(Codex 读文件走 shell,网页搜索是托管的、不触发 hook)。 */
export function codexProfile(
  toolName: string,
  input: unknown,
  cwd: string,
): ToolProfile | undefined {
  const mcp = claudeMcpTool(toolName);
  if (mcp !== null)
    return { name: "mcp", input: { name: mcp, arguments: isRecord(input) ? input : {} } };
  const command = stringField(input, "command");
  if (command === undefined) return undefined;
  if (toolName === "Bash") return { name: "shell", input: { command } };
  if (toolName === "apply_patch") {
    const operations = applyPatchOperations(command, cwd);
    return operations === null ? undefined : { name: "file.modify", input: { operations } };
  }
  return undefined;
}

export const codexFormat: BridgeFormat = {
  parse(native) {
    if (!isRecord(native)) return null;
    const nativeEvent = native.hook_event_name;
    const toolName = native.tool_name;
    if (typeof toolName !== "string") return null;
    if (
      nativeEvent !== "PreToolUse" &&
      nativeEvent !== "PostToolUse" &&
      nativeEvent !== "PermissionRequest"
    )
      return null;
    const cwd = stringField(native, "cwd") ?? "";
    const profile = codexProfile(toolName, native.tool_input, cwd);
    const call: ToolHookCall = {
      event: nativeEvent === "PostToolUse" ? "PostToolUse" : "PreToolUse",
      nativeEvent,
      sessionId: stringField(native, "session_id") ?? "",
      cwd,
      toolUseId: stringField(native, "tool_use_id") ?? "",
      toolName,
      toolInput: native.tool_input,
      ...(nativeEvent === "PermissionRequest" ? { permissionOnly: true as const } : {}),
      ...(nativeEvent === "PostToolUse" ? { toolResult: native.tool_response } : {}),
      ...(() => {
        if (profile === undefined) return {};
        if (nativeEvent !== "PostToolUse") return { profile };
        // 结果:Bash 没有退出码、apply_patch 分不清成败,不给;MCP 的就是 CallToolResult
        const response = native.tool_response;
        return profile.name === "mcp" && isRecord(response) && Array.isArray(response.content)
          ? { profile: { ...profile, result: response } }
          : {};
      })(),
    };
    return call;
  },

  render(call, verdict) {
    if (call.nativeEvent === "PermissionRequest")
      return verdict.kind === "allow" || verdict.kind === "deny"
        ? JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PermissionRequest",
              decision:
                verdict.kind === "allow"
                  ? { behavior: "allow" }
                  : { behavior: "deny", message: verdict.reason },
            },
          })
        : "";
    if (call.event === "PreToolUse")
      return verdict.kind === "deny"
        ? JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: verdict.reason,
            },
          })
        : "";
    return verdict.kind === "context"
      ? JSON.stringify({
          hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: verdict.context },
        })
      : "";
  },
};
