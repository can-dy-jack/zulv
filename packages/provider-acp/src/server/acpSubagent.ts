/**
 * 认出派出子 agent 的工具调用和子 agent 内部的工具调用。ACP v1 没有标准字段(子会话是 v2 的 RFD),
 * 只认各家放在 `_meta` 里的扩展(以后支持别的 agent 在 `MATCHERS` 里加一项),和 opencode 的 `subagent` 工具。
 */
export interface SubagentInfo {
  /** 这次调用派出一个子 agent。 */
  readonly subagent?: true;
  /** 子 agent 内部的调用:派出它的那个调用的 id。 */
  readonly parentId?: string;
  /**
   * 子 agent 内部的调用:它所在的子会话(opencode 只给这个,派出它的调用要由 `subagentLaunch` 对上)。
   * `title` 是子任务标题,agent 把它加在了工具标题前面(`标题: read`)。
   */
  readonly childSession?: { readonly id: string; readonly title?: string };
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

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

/**
 * opencode(2026-12 实测 2.5.1):子会话里的工具调用转发到父会话上,`toolCallId` 是 `子会话:调用`,
 * `_meta["opencode/child-session"] = { id, parentID, depth, title }`。
 */
function opencodeChild(meta: Record<string, unknown>): SubagentInfo | null {
  const child = record(meta["opencode/child-session"]);
  const id = nonEmpty(child?.["id"]);
  if (id === undefined) return null;
  const title = nonEmpty(child?.["title"]);
  return { childSession: { id, ...(title === undefined ? {} : { title }) } };
}

/**
 * vibe-acp(3.2.3 源码核对):派出子 agent 的调用是 kind="think" 的工具卡,`_meta.effect_kind` 是
 * `"subagent"`,`_meta.tool_name` 是 `agents.spawn`(旧会话回放是 `subagent.spawn`),`_meta.agent` 是
 * agent 类型、`_meta.task` 是任务文本、返回时带 `child_session_id`/`turn_count`/`response`。
 * 子 agent 内部的调用完全不上 ACP 线(app-server 层就丢了),没有 parentId / childSession 这两类
 * 信息,只有派出卡片本身能认出来。
 */
function vibeSpawn(meta: Record<string, unknown>): SubagentInfo | null {
  if (meta["effect_kind"] !== "subagent") return null;
  const toolName = meta["tool_name"];
  if (toolName !== undefined && toolName !== "agents.spawn" && toolName !== "subagent.spawn")
    return null;
  return { subagent: true };
}

const MATCHERS: ReadonlyArray<(meta: Record<string, unknown>) => SubagentInfo | null> = [
  claudeCode,
  opencodeChild,
  vibeSpawn,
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

/**
 * 不带 `_meta`、靠工具本身认出来的派出子 agent 的调用(opencode 的 `subagent` 工具:原始工具名在非标准的
 * `name` 里;Factory Droid 的 `Task` 工具:没有 `name`，标题就是工具名)。`description` 是子任务标题
 * (opencode 和子会话的 `title` 相同),`childSession` 是派出的子会话
 * (`rawOutput.metadata.sessionID`,工具返回时才有)。认不出是 null。传进来的是合并过历次更新的状态。
 */
export function subagentLaunch(tool: {
  readonly name?: unknown;
  readonly title?: unknown;
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
}): { readonly description?: string; readonly childSession?: string } | null {
  // `task` 是 opencode 认的旧名字(它的 ACP 也把 task 当成 subagent)
  if (tool.name === "subagent" || tool.name === "task") {
    const description = nonEmpty(record(tool.rawInput)?.["description"]);
    const childSession = nonEmpty(record(record(tool.rawOutput)?.["metadata"])?.["sessionID"]);
    return {
      ...(description === undefined ? {} : { description }),
      ...(childSession === undefined ? {} : { childSession }),
    };
  }
  // Factory Droid(0.233.0 实测):没有 `name` 也没有 `_meta`,派出卡片是标题为 "Task" 的工具调用,
  // rawInput 带 `subagent_type` / `description` / `prompt`。子 agent 内部的调用完全不上 ACP 线,
  // 只有派出卡片能认;返回值的文本开头藏着 `session_id: …`,但没有通道消费子会话,不解析。
  if (tool.name === undefined && tool.title === "Task") {
    const input = record(tool.rawInput);
    if (input !== null && nonEmpty(input["subagent_type"]) !== undefined) {
      const description = nonEmpty(input["description"]);
      return description === undefined ? {} : { description };
    }
  }
  return null;
}
