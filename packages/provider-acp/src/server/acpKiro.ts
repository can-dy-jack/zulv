import type { ContextBreakdownInfo } from "@zulv/provider-core/server/adapter";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 从 `_meta.kiro` 里取一个数字字段。 */
function num(record: Json, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** `_meta.kiro` 里的总占用百分比(0–100,相对模型窗口)。Kiro 不发 `usage_update`,上下文用量只有这个。 */
export function parseKiroContextPercent(meta: unknown): number | null {
  if (!isRecord(meta)) return null;
  const kiro = meta["kiro"];
  if (!isRecord(kiro)) return null;
  const contextUsage = isRecord(kiro["contextUsage"]) ? kiro["contextUsage"] : kiro;
  const percent = num(contextUsage, "usagePercentage");
  return percent !== null && percent >= 0 ? percent : null;
}

/**
 * 解析 Kiro `session_info_update` 里 `_meta.kiro.breakdown` 的上下文构成(3.14.0 实测):
 *
 * ```json
 * {
 *   "contextFiles":  { "tokens": 0, "percent": 0, "items": [] },
 *   "tools":         { "tokens": 10948, "percent": 1.1,
 *                      "builtin": { "tokens": 10948, "percent": 1.1 },
 *                      "mcp":     { "tokens": 0, "percent": 0 } },
 *   "memory":        { "tokens": 0, "percent": 0 },
 *   "kiroResponses": { "tokens": 1, "percent": 0.1 },
 *   "yourPrompts":   { "tokens": 7, "percent": 0.6 },
 *   "sessionFiles":  { "tokens": 0, "percent": 0, "items": [] }
 * }
 * ```
 *
 * 只有 `percent`(相对模型窗口,各项之和对得上总占用)可信:第一次模型请求之后 `tokens` 会对不上
 * (上面的 `yourPrompts` 实际占 0.6% ≈ 6000 token)。窗口大小这里不知道,所以每项带上 `percent`、
 * `size` 为 null,由服务端按窗口换算成 token。认不出就返回 null。
 * 映射到 zulv 的分类:装不下的保留原文标签、key 为 null。
 */
export function parseKiroContextBreakdown(meta: unknown): ContextBreakdownInfo | null {
  if (!isRecord(meta)) return null;
  const kiro = meta["kiro"];
  if (!isRecord(kiro)) return null;
  const breakdown = kiro["breakdown"];
  if (!isRecord(breakdown)) return null;

  const categories: Array<ContextBreakdownInfo["categories"][number]> = [];

  const addCategory = (
    key: ContextBreakdownInfo["categories"][number]["key"],
    label: string,
    ...entries: unknown[]
  ) => {
    let tokens = 0;
    let percent = 0;
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      tokens += num(entry, "tokens") ?? 0;
      percent += num(entry, "percent") ?? 0;
    }
    if (percent > 0) categories.push({ key, label, tokens, percent });
  };

  // tools:builtin → systemTools,tools.mcp → mcpTools;没有细分时整个归到 systemTools
  const tools = breakdown["tools"];
  if (isRecord(tools)) {
    if (isRecord(tools["builtin"]) || isRecord(tools["mcp"])) {
      addCategory("systemTools", "Tools", tools["builtin"]);
      addCategory("mcpTools", "MCP Tools", tools["mcp"]);
    } else addCategory("systemTools", "Tools", tools);
  }
  addCategory("memoryFiles", "Memory", breakdown["memory"]);
  addCategory("messages", "Messages", breakdown["yourPrompts"], breakdown["kiroResponses"]);
  // contextFiles / sessionFiles:zulv 没有对应分类,保留原文标签
  addCategory(null, "Context Files", breakdown["contextFiles"]);
  addCategory(null, "Session Files", breakdown["sessionFiles"]);

  if (categories.length === 0) return null;
  const used = categories.reduce((sum, category) => sum + category.tokens, 0);
  return { categories, used, size: null };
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
