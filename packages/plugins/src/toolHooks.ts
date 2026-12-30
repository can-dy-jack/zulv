import { isRecord } from "./spec.ts";

// PreToolUse / PostToolUse 经 agent 里的桥接触发(design.md §2.2):桥接把 agent 原生的 hook 输入原样交给
// zulv,zulv 按这个 agent 的格式翻成规范的输入(带 `tool_profile`)、跑处理器,再把合并后的结论翻回原生输出。
// 各 agent 的格式在 `bridgeFormats/` 下,一个 agent 一个文件。

/** 规范的工具画像(§7.3.6 / §7.3.7)。`result` 只在 PostToolUse 里有。 */
export interface ToolProfile {
  readonly name: "shell" | "file.read" | "file.modify" | "web.fetch" | "web.search" | "mcp";
  readonly input: Readonly<Record<string, unknown>>;
  readonly result?: Readonly<Record<string, unknown>>;
}

/** 一次工具 hook 调用,已经翻成规范的字段。 */
export interface ToolHookCall {
  readonly event: "PreToolUse" | "PostToolUse";
  /** agent 原生的事件名(翻回原生输出时要用,例如 Claude 的 PostToolUseFailure)。 */
  readonly nativeEvent: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly toolUseId: string;
  readonly toolName: string;
  readonly toolInput: unknown;
  /** PostToolUse 才有。 */
  readonly toolResult?: unknown;
  readonly profile?: ToolProfile;
  /**
   * 这不是一次新的调用,是 agent 要弹权限确认前问一声(Codex 的 PermissionRequest:规范的 allow 只能从这里给)。
   * 不再跑处理器,只看同一个调用在 PreToolUse 时有没有被放行。
   */
  readonly permissionOnly?: true;
}

/** 合并后给 agent 的结论。 */
export type ToolHookVerdict =
  | { readonly kind: "deny"; readonly reason: string }
  | { readonly kind: "allow" }
  | { readonly kind: "context"; readonly context: string }
  | { readonly kind: "none" };

/** 一个 agent 的原生格式:原生输入 → 规范的调用(不是要处理的事件就是 null),结论 → 原生的标准输出。 */
export interface BridgeFormat {
  parse(native: unknown): ToolHookCall | null;
  render(call: ToolHookCall, verdict: ToolHookVerdict): string;
}

/** 交给处理器的标准输入(§7.3.6 / §7.3.7)。 */
export function toolHookInput(call: ToolHookCall): Record<string, unknown> {
  return {
    hook_event_name: call.event,
    session_id: call.sessionId,
    cwd: call.cwd,
    tool_use_id: call.toolUseId,
    tool_name: call.toolName,
    tool_input: call.toolInput ?? null,
    ...(call.event === "PostToolUse" ? { tool_result: call.toolResult ?? null } : {}),
    ...(call.profile === undefined
      ? {}
      : {
          tool_profile: {
            name: call.profile.name,
            input: call.profile.input,
            ...(call.event === "PostToolUse" && call.profile.result !== undefined
              ? { result: call.profile.result }
              : {}),
          },
        }),
  };
}

/** PostToolUse 的画像要带结果;结果拿不准(没有退出码、没有状态码)时整个画像都不给(§7.3.7)。 */
export const withResult = (
  profile: ToolProfile | undefined,
  result: Readonly<Record<string, unknown>> | undefined,
): ToolProfile | undefined =>
  profile === undefined || result === undefined ? undefined : { ...profile, result };

export const isAbsolutePath = (path: unknown): path is string =>
  typeof path === "string" && (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path));

export const isHttpUrl = (url: unknown): url is string => {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

export const stringField = (value: unknown, key: string): string | undefined => {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "string" ? field : undefined;
};
