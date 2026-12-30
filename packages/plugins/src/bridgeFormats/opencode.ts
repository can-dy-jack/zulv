import { posix, win32 } from "node:path";
import { isRecord } from "../spec.ts";
import {
  isHttpUrl,
  stringField,
  type BridgeFormat,
  type ToolHookCall,
  type ToolProfile,
} from "../toolHooks.ts";

// opencode 2.x 的 hook 走 zulv 生成的 opencode 插件(`OPENCODE_CONFIG_CONTENT` 的 `plugins`):
// `ctx.tool.hook("execute.before" / "execute.after")` 把事件原样交过来,扩展自己定的形状是
// `{ hook, sessionId, cwd, toolName, toolCallId, input, codemode, result? }`(`result` 是 opencode 的
// `{ status, result: { output, content, metadata } | error }`)。回给插件 `{ block, reason }` 或 `{ appendText }`。
// 工具(2.7.0 二进制核对,研究记录 g2 §3C):`shell {command}`、`read {path}`、`write {path}`、`edit {path}`、
// `patch {patchText}`、`webfetch {url}`、`websearch {query}`;MCP 工具名 `<服务>_<工具>` 拆不准,不给画像。

const resolvePath = (cwd: string, path: string): string => {
  const lib = /^[A-Za-z]:[\\/]/.test(cwd) ? win32 : posix;
  return lib.isAbsolute(path) ? lib.normalize(path) : lib.resolve(cwd, path);
};

/** `patch` 的补丁头(和 Codex 的 apply_patch 同一种写法)。 */
function patchOperations(patch: string, cwd: string): Array<Record<string, string>> | null {
  const operations: Array<Record<string, string>> = [];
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

export function opencodeProfile(
  toolName: string,
  input: unknown,
  cwd: string,
  codemode: boolean,
): ToolProfile | undefined {
  // Code Mode 里嵌套调用的工具,hook 看到的输入不一定是它自己的参数
  if (codemode) return undefined;
  const path = stringField(input, "path");
  switch (toolName) {
    case "shell":
    case "bash": {
      const command = stringField(input, "command");
      return command === undefined ? undefined : { name: "shell", input: { command } };
    }
    case "read":
      return path === undefined || cwd === ""
        ? undefined
        : { name: "file.read", input: { path: resolvePath(cwd, path) } };
    case "write":
    case "edit":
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
    case "patch": {
      const text = stringField(input, "patchText");
      const operations = text === undefined || cwd === "" ? null : patchOperations(text, cwd);
      return operations === null ? undefined : { name: "file.modify", input: { operations } };
    }
    case "webfetch": {
      const url = stringField(input, "url");
      return isHttpUrl(url) ? { name: "web.fetch", input: { url } } : undefined;
    }
    case "websearch": {
      const query = stringField(input, "query");
      return query === undefined || query === ""
        ? undefined
        : { name: "web.search", input: { queries: [query] } };
    }
    default:
      return undefined;
  }
}

/** 结果画像:shell 的退出码在 `metadata.exitCode`(中断时是 null,这时不给)。导出给测试。 */
export function opencodeResult(
  profile: ToolProfile | undefined,
  outcome: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (profile === undefined || !isRecord(outcome)) return undefined;
  const failed = outcome.status === "error";
  const error = failed
    ? typeof outcome.error === "string"
      ? outcome.error
      : (stringField(outcome.error, "message") ?? "")
    : "";
  const result = isRecord(outcome.result) ? outcome.result : {};
  const output = typeof result.output === "string" ? result.output : undefined;
  switch (profile.name) {
    case "shell": {
      const metadata = isRecord(result.metadata) ? result.metadata : {};
      return !failed && Number.isInteger(metadata.exitCode) && output !== undefined
        ? { output, exit_code: metadata.exitCode }
        : undefined;
    }
    case "file.read":
      if (failed) return { error };
      return output === undefined ? undefined : { content: [{ type: "text", text: output }] };
    case "file.modify":
      return failed ? { error } : {};
    default:
      return undefined;
  }
}

export const opencodeFormat: BridgeFormat = {
  parse(native) {
    if (!isRecord(native)) return null;
    const hook = native.hook;
    const toolName = native.toolName;
    if ((hook !== "tool_call" && hook !== "tool_result") || typeof toolName !== "string")
      return null;
    const cwd = stringField(native, "cwd") ?? "";
    const profile = opencodeProfile(toolName, native.input, cwd, native.codemode === true);
    const post = hook === "tool_result";
    const result = post ? opencodeResult(profile, native.result) : undefined;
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
    // allow:插件记下这个调用 id,opencode 问权限(`permission` 的 evaluate)时直接放行
    if (call.event === "PreToolUse")
      return verdict.kind === "deny"
        ? JSON.stringify({ block: true, reason: verdict.reason })
        : verdict.kind === "allow"
          ? JSON.stringify({ allow: true })
          : "";
    return verdict.kind === "context" ? JSON.stringify({ appendText: verdict.context }) : "";
  },
};
