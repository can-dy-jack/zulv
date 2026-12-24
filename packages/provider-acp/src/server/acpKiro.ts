import type { ContextBreakdownInfo } from "@zulv/provider-core/server/adapter";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 从 `_meta.kiro` 里取一个数字字段。 */
function num(record: Json, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 解析 Kiro `session_info_update` 里 `_meta.kiro.breakdown` 的上下文构成(3.13.0 实测):
 *
 * ```json
 * {
 *   "contextFiles":  { "tokens": 0, "percent": 0, "items": [] },
 *   "tools":         { "tokens": 6287, "percent": 0.6,
 *                      "builtin": { "tokens": 6287, "percent": 0.6 },
 *                      "mcp":     { "tokens": 0, "percent": 0 } },
 *   "memory":        { "tokens": 0, "percent": 0 },
 *   "kiroResponses": { "tokens": 0, "percent": 0 },
 *   "yourPrompts":   { "tokens": 4531, "percent": 0.5 },
 *   "sessionFiles":  { "tokens": 0, "percent": 0, "items": [] }
 * }
 * ```
 *
 * 同时 `_meta.kiro.contextUsage` 带 `usagePercentage` 和 `summarizationThreshold`。
 * 认不出就返回 null。映射到 zulv 的分类:kiro 的分类和 zulv 的不完全一一对应,
 * 装不下的保留原文标签、key 为 null。
 */
export function parseKiroContextBreakdown(meta: unknown): ContextBreakdownInfo | null {
  if (!isRecord(meta)) return null;
  const kiro = meta["kiro"];
  if (!isRecord(kiro)) return null;
  const breakdown = kiro["breakdown"];
  if (!isRecord(breakdown)) return null;

  const categories: Array<{
    key: ContextBreakdownInfo["categories"][number]["key"];
    label: string;
    tokens: number;
  }> = [];
  let used = 0;

  const addCategory = (
    key: ContextBreakdownInfo["categories"][number]["key"],
    label: string,
    tokens: number,
  ) => {
    if (tokens <= 0) return;
    categories.push({ key, label, tokens });
    used += tokens;
  };

  // tools:builtin → systemTools,tools.mcp → mcpTools
  const tools = breakdown["tools"];
  if (isRecord(tools)) {
    const builtin = isRecord(tools["builtin"]) ? num(tools["builtin"], "tokens") : null;
    const mcp = isRecord(tools["mcp"]) ? num(tools["mcp"], "tokens") : null;
    const total = num(tools, "tokens");
    // 有细分用细分,没有细分用总数归到 systemTools
    if (builtin !== null || mcp !== null) {
      if (builtin !== null) addCategory("systemTools", "Tools", builtin);
      if (mcp !== null) addCategory("mcpTools", "MCP Tools", mcp);
    } else if (total !== null) {
      addCategory("systemTools", "Tools", total);
    }
  }

  // memory → memoryFiles
  const memory = breakdown["memory"];
  if (isRecord(memory)) {
    const tokens = num(memory, "tokens");
    if (tokens !== null) addCategory("memoryFiles", "Memory", tokens);
  }

  // yourPrompts + kiroResponses → messages
  const prompts = isRecord(breakdown["yourPrompts"])
    ? num(breakdown["yourPrompts"], "tokens")
    : null;
  const responses = isRecord(breakdown["kiroResponses"])
    ? num(breakdown["kiroResponses"], "tokens")
    : null;
  const messages = (prompts ?? 0) + (responses ?? 0);
  if (messages > 0) addCategory("messages", "Messages", messages);

  // contextFiles / sessionFiles:zulv 没有对应分类,保留原文标签
  const contextFiles = isRecord(breakdown["contextFiles"])
    ? num(breakdown["contextFiles"], "tokens")
    : null;
  if (contextFiles !== null) addCategory(null, "Context Files", contextFiles);

  const sessionFiles = isRecord(breakdown["sessionFiles"])
    ? num(breakdown["sessionFiles"], "tokens")
    : null;
  if (sessionFiles !== null) addCategory(null, "Session Files", sessionFiles);

  if (categories.length === 0) return null;

  // 上下文总量:Kiro 给的是百分比(usagePercentage),没有绝对 token 数。
  // 用已用 token 除以百分比反推总量;算不出来就是 null。
  const contextUsage = isRecord(kiro["contextUsage"]) ? kiro["contextUsage"] : null;
  const usagePercentage =
    contextUsage !== null ? num(contextUsage, "usagePercentage") : num(kiro, "usagePercentage");
  const size =
    usagePercentage !== null && usagePercentage > 0
      ? Math.round((used / usagePercentage) * 100)
      : null;

  return {
    categories,
    used,
    size,
  };
}

/**
 * Kiro 的 `autopilot` 配置项 id(3.13.0 实测)。权限控制不走 mode 轴,走这个独立的 select:
 * `on` = 自动执行工具不确认,`off` = 文件改动前问用户。
 */
export const KIRO_AUTOPILOT_CONFIG_ID = "autopilot";

/** zulv 权限模式 → Kiro autopilot 配置值。没有对应档的退到 `off`(最严格)。 */
export function kiroAutopilotValue(mode: string): "on" | "off" {
  return mode === "full-access" ? "on" : "off";
}

export interface KiroTurnCredit {
  readonly amount: number;
  readonly unit: string;
  readonly unitPlural?: string;
}

/**
 * Kiro 回合末推的 `session_info_update`,`_meta.kiro.kind` 为 `"turn_completion"` 时
 * `promptTurnSummaries` 是这个回合每次模型请求的计量(3.14.0 源码核对 + 实测):
 *
 * ```json
 * { "kind": "turn_completion", "status": "success", "elapsedTime": 3735,
 *   "promptTurnSummaries": [{ "unit": "credit", "unitPlural": "credits",
 *                             "usage": 0.1004, "usedTools": ["read_file"] }] }
 * ```
 *
 * 同单位的已经由 Kiro 合并成一项(两次模型请求只有一项);这里再按单位合并一次以防万一。
 * 同时还有一条 `kind: "session_usage"` 的会话累计,不用它(zulv 的线程可能跨好几个 Kiro 会话)。
 * 接回会话时重放的历史带 `_meta.kiro.replay: true`,不算(那是以前回合的花费)。
 * 不是这一条、或一项都认不出时返回 null;0 的项丢掉。
 */
export function parseKiroTurnCredits(meta: unknown): ReadonlyArray<KiroTurnCredit> | null {
  if (!isRecord(meta)) return null;
  const kiro = meta["kiro"];
  if (!isRecord(kiro) || kiro["kind"] !== "turn_completion" || kiro["replay"] === true) return null;
  const summaries = kiro["promptTurnSummaries"];
  if (!Array.isArray(summaries)) return null;
  const byUnit = new Map<string, { amount: number; unitPlural?: string }>();
  for (const summary of summaries) {
    if (!isRecord(summary)) continue;
    const amount = num(summary, "usage");
    const unit = typeof summary["unit"] === "string" ? summary["unit"].trim() : "";
    if (amount === null || amount <= 0 || unit === "") continue;
    const plural = typeof summary["unitPlural"] === "string" ? summary["unitPlural"].trim() : "";
    const entry = byUnit.get(unit);
    if (entry === undefined)
      byUnit.set(unit, { amount, ...(plural === "" ? {} : { unitPlural: plural }) });
    else entry.amount += amount;
  }
  if (byUnit.size === 0) return null;
  return [...byUnit].map(([unit, entry]) => ({ unit, ...entry }));
}
