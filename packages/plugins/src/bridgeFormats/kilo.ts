import { posix, win32 } from "node:path";
import { isRecord } from "../spec.ts";
import {
  isHttpUrl,
  stringField,
  type BridgeFormat,
  type ToolHookCall,
  type ToolProfile,
} from "../toolHooks.ts";

// Kilo(opencode 1.x 的分支,7.8.40 源码核对,研究记录 g2 §4):hook 走 zulv 写进配置目录的 1.x 插件,
// `tool.execute.before(input: { tool, sessionID, callID }, output: { args })` 抛错拦下,
// `tool.execute.after(input: { …, args }, output: { title, output, metadata })` 改 `output.output` 接上下文
// (工具出错时不触发 after)。插件交过来 `{ hook, sessionId, cwd, toolName, toolCallId, input, result? }`。
// 工具:`bash {command}`、`read {filePath}`、`write {filePath}`、`edit {filePath}`、`apply_patch {patchText}`、
// `webfetch {url}`、`websearch {query}`;bash 的退出码在 `metadata.exit`。`permission.ask` 从不触发,没有 allow。

const resolvePath = (cwd: string, path: string): string => {
  const lib = /^[A-Za-z]:[\\/]/.test(cwd) ? win32 : posix;
  return lib.isAbsolute(path) ? lib.normalize(path) : lib.resolve(cwd, path);
};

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

export function kiloProfile(
  toolName: string,
  input: unknown,
  cwd: string,
): ToolProfile | undefined {
  const path = stringField(input, "filePath");
  switch (toolName) {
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
    case "apply_patch": {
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

/** after 只在成功时触发:bash 读 `metadata.exit`,读文件给输出文字,改文件是 `{}`。导出给测试。 */
export function kiloResult(
  profile: ToolProfile | undefined,
  result: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (profile === undefined || !isRecord(result)) return undefined;
  const output = typeof result.output === "string" ? result.output : undefined;
  const metadata = isRecord(result.metadata) ? result.metadata : {};
  switch (profile.name) {
    case "shell":
      return output !== undefined && Number.isInteger(metadata.exit)
        ? { output, exit_code: metadata.exit }
        : undefined;
    case "file.read":
      return output === undefined ? undefined : { content: [{ type: "text", text: output }] };
    case "file.modify":
      return {};
    default:
      return undefined;
  }
}

export const kiloFormat: BridgeFormat = {
  parse(native) {
    if (!isRecord(native)) return null;
    const hook = native.hook;
    const toolName = native.toolName;
    if ((hook !== "tool_call" && hook !== "tool_result") || typeof toolName !== "string")
      return null;
    const cwd = stringField(native, "cwd") ?? "";
    const profile = kiloProfile(toolName, native.input, cwd);
    const post = hook === "tool_result";
    const result = post ? kiloResult(profile, native.result) : undefined;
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
