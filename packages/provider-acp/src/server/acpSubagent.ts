/**
 * 认出派出子 agent 的工具调用和子 agent 内部的工具调用。ACP v1 没有标准字段(子会话是 v2 的 RFD),
 * 只认各家放在 `_meta` 里的扩展;以后支持别的 agent 在 `MATCHERS` 里加一项。
 */
export interface SubagentInfo {
  /** 这次调用派出一个子 agent。 */
  readonly subagent?: true;
  /** 子 agent 内部的调用:派出它的那个调用的 id。 */
  readonly parentId?: string;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** claude-agent-acp:`_meta.claudeCode` 的 `toolName`(Agent,旧版 Task)、`subagent`、`parentToolUseId`。 */
function claudeCode(meta: Record<string, unknown>): SubagentInfo | null {
  const claude = record(meta["claudeCode"]);
  if (claude === null) return null;
  const toolName = claude["toolName"];
  const subagent = claude["subagent"] === true || toolName === "Agent" || toolName === "Task";
  const parent = claude["parentToolUseId"];
  return {
    ...(subagent ? { subagent: true as const } : {}),
    ...(typeof parent === "string" && parent !== "" ? { parentId: parent } : {}),
  };
}

const MATCHERS: ReadonlyArray<(meta: Record<string, unknown>) => SubagentInfo | null> = [
  claudeCode,
];

/** 工具调用(`tool_call` / `tool_call_update`)的 `_meta` 里认出来的子 agent 信息;认不出是 null。 */
export function subagentInfo(meta: unknown): SubagentInfo | null {
  const value = record(meta);
  if (value === null) return null;
  for (const match of MATCHERS) {
    const info = match(value);
    if (info !== null) return info;
  }
  return null;
}
