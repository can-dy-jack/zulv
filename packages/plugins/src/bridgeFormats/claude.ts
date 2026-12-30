import { isRecord } from "../spec.ts";
import {
  isAbsolutePath,
  isHttpUrl,
  stringField,
  withResult,
  type BridgeFormat,
  type ToolHookCall,
  type ToolProfile,
} from "../toolHooks.ts";

// Claude Code(claude-agent-acp)的原生 hook 格式(code.claude.com/docs/en/hooks;研究记录 g1 §C):
// 输入 `{ session_id, cwd, hook_event_name, tool_name, tool_input, tool_use_id, tool_response | error }`,
// 失败的工具调用走 PostToolUseFailure;输出放在 `hookSpecificOutput` 里。

/** `mcp__<服务>__<工具>` → 工具名(服务名里不会有 `__`:zulv 交出去的名字只含字母数字下划线,Claude 也会清洗)。 */
export function claudeMcpTool(toolName: string): string | null {
  if (!toolName.startsWith("mcp__")) return null;
  const rest = toolName.slice("mcp__".length);
  const split = rest.indexOf("__");
  return split <= 0 || split + 2 >= rest.length ? null : rest.slice(split + 2);
}

/** 调用前的画像:只认核对过语义的原生工具。 */
export function claudeProfile(toolName: string, input: unknown): ToolProfile | undefined {
  const mcp = claudeMcpTool(toolName);
  if (mcp !== null)
    return { name: "mcp", input: { name: mcp, arguments: isRecord(input) ? input : {} } };
  switch (toolName) {
    case "Bash":
    case "PowerShell": {
      const command = stringField(input, "command");
      return command === undefined ? undefined : { name: "shell", input: { command } };
    }
    case "Read": {
      const path = stringField(input, "file_path");
      return isAbsolutePath(path) ? { name: "file.read", input: { path } } : undefined;
    }
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit": {
      const path = stringField(input, toolName === "NotebookEdit" ? "notebook_path" : "file_path");
      return isAbsolutePath(path)
        ? {
            name: "file.modify",
            input: { operations: [{ kind: toolName === "Write" ? "write" : "edit", path }] },
          }
        : undefined;
    }
    case "WebFetch": {
      const url = stringField(input, "url");
      return isHttpUrl(url) ? { name: "web.fetch", input: { url } } : undefined;
    }
    case "WebSearch": {
      const query = stringField(input, "query");
      return query === undefined || query === ""
        ? undefined
        : { name: "web.search", input: { queries: [query] } };
    }
    default:
      return undefined;
  }
}

/** 调用后的结果画像;拿不准就是 undefined(整个画像不给)。导出给测试。 */
export function claudeResult(
  profile: ToolProfile | undefined,
  response: unknown,
  error: string | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (profile === undefined) return undefined;
  switch (profile.name) {
    case "shell": {
      // 成功的 Bash 结果没有退出码(有的非 0 也算成功),只有失败时第一行是 "Exit code N"
      const match = error === undefined ? null : /^Exit code (\d+)\r?\n?([\s\S]*)$/.exec(error);
      return match === null ? undefined : { output: match[2] ?? "", exit_code: Number(match[1]) };
    }
    case "file.read": {
      if (error !== undefined) return { error };
      const file = isRecord(response) && isRecord(response.file) ? response.file : null;
      const text = file === null ? undefined : stringField(file, "content");
      return isRecord(response) && response.type === "text" && text !== undefined
        ? { content: [{ type: "text", text }] }
        : undefined;
    }
    case "file.modify":
      return error === undefined ? {} : { error };
    case "web.fetch": {
      if (!isRecord(response) || typeof response.code !== "number") return undefined;
      const text = stringField(response, "result") ?? "";
      return { status_code: response.code, content: [{ type: "text", text }] };
    }
    case "mcp":
      if (error !== undefined) return { content: [{ type: "text", text: error }], isError: true };
      if (Array.isArray(response)) return { content: response };
      return isRecord(response) && Array.isArray(response.content) ? response : undefined;
    default:
      // 搜索结果的原生形状没有核对过
      return undefined;
  }
}

export const claudeFormat: BridgeFormat = {
  parse(native) {
    if (!isRecord(native)) return null;
    const nativeEvent = native.hook_event_name;
    const event =
      nativeEvent === "PreToolUse"
        ? "PreToolUse"
        : nativeEvent === "PostToolUse" || nativeEvent === "PostToolUseFailure"
          ? "PostToolUse"
          : null;
    const toolName = native.tool_name;
    if (event === null || typeof toolName !== "string") return null;
    const profile = claudeProfile(toolName, native.tool_input);
    const failed = nativeEvent === "PostToolUseFailure";
    const error = failed ? (stringField(native, "error") ?? "") : undefined;
    const call: ToolHookCall = {
      event,
      nativeEvent: String(nativeEvent),
      sessionId: stringField(native, "session_id") ?? "",
      cwd: stringField(native, "cwd") ?? "",
      toolUseId: stringField(native, "tool_use_id") ?? "",
      toolName,
      toolInput: native.tool_input,
      ...(event === "PostToolUse" ? { toolResult: failed ? error : native.tool_response } : {}),
      ...(event === "PreToolUse"
        ? profile === undefined
          ? {}
          : { profile }
        : (() => {
            const withRes = withResult(profile, claudeResult(profile, native.tool_response, error));
            return withRes === undefined ? {} : { profile: withRes };
          })()),
    };
    return call;
  },

  render(call, verdict) {
    if (call.event === "PreToolUse") {
      if (verdict.kind !== "deny" && verdict.kind !== "allow") return "";
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: verdict.kind,
          ...(verdict.kind === "deny" ? { permissionDecisionReason: verdict.reason } : {}),
        },
      });
    }
    return verdict.kind === "context"
      ? JSON.stringify({
          hookSpecificOutput: {
            hookEventName: call.nativeEvent,
            additionalContext: verdict.context,
          },
        })
      : "";
  },
};
