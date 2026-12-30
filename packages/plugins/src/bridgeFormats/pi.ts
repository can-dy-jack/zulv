import { posix, win32 } from "node:path";
import { isRecord } from "../spec.ts";
import {
  stringField,
  type BridgeFormat,
  type ToolHookCall,
  type ToolProfile,
} from "../toolHooks.ts";
import { claudeMcpTool } from "./claude.ts";

// pi 的 hook 走 zulv 写的扩展(`-e`):`pi.on("tool_call")` / `pi.on("tool_result")` 把事件原样交过来,
// 形状是扩展自己定的 `{ hook, sessionId, cwd, toolName, toolCallId, input, result? }`;回给扩展的是
// `{ block, reason }`(拒绝)或 `{ appendText }`(补充上下文,扩展接在结果后面)。pi 没有权限确认,allow 什么都不用做。
// 工具形状见 pi 文档 extensions.md 和研究记录 g2 §1C:bash 的 `structuredContent` 是 `{ output, exit_code }`。

const resolvePath = (cwd: string, path: string): string => {
  const lib = /^[A-Za-z]:[\\/]/.test(cwd) ? win32 : posix;
  return lib.isAbsolute(path) ? lib.normalize(path) : lib.resolve(cwd, path);
};

export function piProfile(toolName: string, input: unknown, cwd: string): ToolProfile | undefined {
  const mcp = claudeMcpTool(toolName);
  if (mcp !== null)
    return { name: "mcp", input: { name: mcp, arguments: isRecord(input) ? input : {} } };
  switch (toolName) {
    case "bash":
    case "powershell": {
      const command = stringField(input, "command");
      return command === undefined ? undefined : { name: "shell", input: { command } };
    }
    case "read": {
      const path = stringField(input, "path");
      return path === undefined || cwd === ""
        ? undefined
        : { name: "file.read", input: { path: resolvePath(cwd, path) } };
    }
    case "write":
    case "edit": {
      const path = stringField(input, "path");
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
    default:
      return undefined;
  }
}

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .filter(
          (block): block is { type: "text"; text: string } =>
            isRecord(block) && block.type === "text" && typeof block.text === "string",
        )
        .map((block) => block.text)
        .join("\n")
    : "";

/** 结果画像(拿不准就是 undefined)。导出给测试。 */
export function piResult(
  profile: ToolProfile | undefined,
  result: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (profile === undefined || !isRecord(result)) return undefined;
  const isError = result.isError === true;
  switch (profile.name) {
    case "shell": {
      const structured = result.structuredContent;
      return isRecord(structured) &&
        typeof structured.output === "string" &&
        Number.isInteger(structured.exit_code)
        ? { output: structured.output, exit_code: structured.exit_code }
        : undefined;
    }
    case "file.read": {
      if (isError) return { error: textOf(result.content) };
      if (!Array.isArray(result.content)) return undefined;
      const content: Array<Record<string, unknown>> = [];
      for (const block of result.content) {
        if (isRecord(block) && block.type === "text" && typeof block.text === "string")
          content.push({ type: "text", text: block.text });
        else if (
          isRecord(block) &&
          block.type === "image" &&
          typeof block.data === "string" &&
          typeof block.mimeType === "string"
        )
          content.push({ type: "binary", media_type: block.mimeType, data: block.data });
        else return undefined;
      }
      return { content };
    }
    case "file.modify":
      return isError ? { error: textOf(result.content) } : {};
    case "mcp": {
      const structured = result.structuredContent;
      return isRecord(structured) && Array.isArray(structured.content) ? structured : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * pi 系(pi 和 omp)扩展交过来的事件:形状一样,工具的画像各家自己给。
 */
export function extensionFormat(
  profileOf: (toolName: string, input: unknown, cwd: string) => ToolProfile | undefined,
): BridgeFormat {
  return {
    parse(native) {
      if (!isRecord(native)) return null;
      const hook = native.hook;
      const toolName = native.toolName;
      if ((hook !== "tool_call" && hook !== "tool_result") || typeof toolName !== "string")
        return null;
      const cwd = stringField(native, "cwd") ?? "";
      const profile = profileOf(toolName, native.input, cwd);
      const post = hook === "tool_result";
      const result = post ? piResult(profile, native.result) : undefined;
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
        return verdict.kind === "deny"
          ? JSON.stringify({ block: true, reason: verdict.reason })
          : "";
      return verdict.kind === "context" ? JSON.stringify({ appendText: verdict.context }) : "";
    },
  };
}

export const piFormat: BridgeFormat = extensionFormat(piProfile);
