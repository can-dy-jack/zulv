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

// Factory Droid 的原生 hook 格式(docs.factory.com/harness/hooks.md + 1.42.0 实测):输入的字段名和 Claude
// 一样,但没有 tool_use_id,也没有 PostToolUseFailure——失败的调用不发 PostToolUse。工具名不同
// (Execute / Read / Create / Edit / ApplyPatch / LS / Glob / Grep / Task / FetchUrl / WebSearch,ApplyPatch
// 的 tool_input 没有 file_path),MCP 工具的 Droid 名是 `<服务>___<tool>`(三根下划线;`mcp__服务__工具`
// 只是 matcher 的别名)。输出放在 hookSpecificOutput 里,PreToolUse 的 additionalContext 不进模型
// (PostToolUse 的进),所以 PreToolUse 只翻 deny / allow,PostToolUse 只翻 context 和 deny(decision: block)。

/** `<服务>___<工具>` → 工具名(交给 zulv 的服务名只含字母数字下划线;取第一个 `___` 前面的当服务名)。 */
export function droidMcpTool(toolName: string): string | null {
  const split = toolName.indexOf("___");
  return split > 0 && split + 3 < toolName.length ? toolName.slice(split + 3) : null;
}

/** 调用前的画像:只认核对过语义的原生工具(1.42.0 实测的字段名)。 */
export function droidProfile(toolName: string, input: unknown): ToolProfile | undefined {
  const mcp = droidMcpTool(toolName);
  if (mcp !== null)
    return { name: "mcp", input: { name: mcp, arguments: isRecord(input) ? input : {} } };
  switch (toolName) {
    case "Execute": {
      const command = stringField(input, "command");
      return command === undefined ? undefined : { name: "shell", input: { command } };
    }
    case "Read": {
      const path = stringField(input, "file_path");
      return isAbsolutePath(path) ? { name: "file.read", input: { path } } : undefined;
    }
    case "Create":
    case "Edit": {
      const path = stringField(input, "file_path");
      return isAbsolutePath(path)
        ? {
            name: "file.modify",
            input: { operations: [{ kind: toolName === "Create" ? "write" : "edit", path }] },
          }
        : undefined;
    }
    case "FetchUrl": {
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
export function droidResult(
  profile: ToolProfile | undefined,
  response: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (profile === undefined) return undefined;
  switch (profile.name) {
    case "shell": {
      // 成功的输出末尾带 `[Process exited with code N]`;失败的调用不发 PostToolUse,所以正常都在。
      // 没有这个标记的输出(形状不认识)整个画像不给。
      if (typeof response !== "string") return undefined;
      const match = /(?:^|\n)\[Process exited with code (\d+)\]\s*$/.exec(response);
      if (match === null) return undefined;
      return {
        output: response.slice(0, match.index).replace(/\n+$/, ""),
        exit_code: Number(match[1]),
      };
    }
    case "file.read":
      // Read 的结果就是文件内容的字符串
      return typeof response === "string"
        ? { content: [{ type: "text", text: response }] }
        : undefined;
    case "file.modify":
      // Create / Edit 的结果是带 success 的 JSON 字符串;能翻成对象且成功才算
      if (typeof response !== "string") return undefined;
      try {
        const parsed: unknown = JSON.parse(response);
        return isRecord(parsed) && parsed["success"] === true ? {} : undefined;
      } catch {
        return undefined;
      }
    case "web.fetch": {
      // FetchUrl 的结果是自己那份文字报告,状态码单独一行 `Status: N`
      if (typeof response !== "string") return undefined;
      const match = /^Status: (\d+)\r?$/m.exec(response);
      return match === null
        ? undefined
        : { status_code: Number(match[1]), content: [{ type: "text", text: response }] };
    }
    default:
      // 搜索和 MCP 的结果形状没核对过
      return undefined;
  }
}

export const droidFormat: BridgeFormat = {
  parse(native) {
    if (!isRecord(native)) return null;
    const nativeEvent = native.hook_event_name;
    const event =
      nativeEvent === "PreToolUse"
        ? "PreToolUse"
        : nativeEvent === "PostToolUse"
          ? "PostToolUse"
          : null;
    const toolName = native.tool_name;
    if (event === null || typeof toolName !== "string") return null;
    const profile = droidProfile(toolName, native.tool_input);
    const call: ToolHookCall = {
      event,
      nativeEvent: event,
      sessionId: stringField(native, "session_id") ?? "",
      cwd: stringField(native, "cwd") ?? "",
      toolUseId: stringField(native, "tool_use_id") ?? "",
      toolName,
      toolInput: native.tool_input,
      ...(event === "PostToolUse" ? { toolResult: native.tool_response } : {}),
      ...(event === "PreToolUse"
        ? profile === undefined
          ? {}
          : { profile }
        : (() => {
            const withRes = withResult(profile, droidResult(profile, native.tool_response));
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
    if (verdict.kind === "context")
      return JSON.stringify({
        hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: verdict.context },
      });
    if (verdict.kind === "deny")
      // 调用已经跑完,deny 只是把问题反馈给 droid(文档:`decision: "block"` 发 reason)
      return JSON.stringify({ decision: "block", reason: verdict.reason });
    return "";
  },
};
