import type { ContextBreakdownInfo } from "@zulv/provider-core/server/adapter";

type CategoryKey = ContextBreakdownInfo["categories"][number]["key"];

/** Claude Code `/context` 里的 token 写法:`13.2k`、`1m`、`~30`、`8`;认不出是 null。 */
export function parseContextTokens(text: string): number | null {
  const match = /^~?\s*(\d+(?:\.\d+)?)\s*([km])?$/i.exec(text.trim().replace(/,/g, ""));
  if (match === null) return null;
  const unit = (match[2] ?? "").toLowerCase();
  return Math.round(Number(match[1]) * (unit === "m" ? 1_000_000 : unit === "k" ? 1000 : 1));
}

/** 分类名 → 已知 id;`free` / `reserved` 是剩余空间和自动压缩预留,不算分类。 */
function categoryOf(label: string): CategoryKey | "free" | "reserved" {
  const name = label.trim().toLowerCase();
  if (name.includes("deferred")) return "deferredTools";
  if (name === "free space") return "free";
  if (name.includes("autocompact") || name.includes("compact buffer")) return "reserved";
  if (name === "system prompt") return "systemPrompt";
  if (name === "system tools") return "systemTools";
  if (name.startsWith("mcp tools")) return "mcpTools";
  if (name.startsWith("custom agents") || name === "agents") return "customAgents";
  if (name.startsWith("memory")) return "memoryFiles";
  if (name === "skills") return "skills";
  if (name === "messages") return "messages";
  return null;
}

const cellsOf = (line: string): string[] | null => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
};

/** omp `/context` 的分类名(`System context` 等没有对应 id 的照原样显示)。 */
function ompCategoryOf(label: string): CategoryKey | "free" | "reserved" {
  switch (label.trim().toLowerCase()) {
    case "free":
      return "free";
    case "auto-compact buf":
      return "reserved";
    case "system prompt":
      return "systemPrompt";
    case "system tools":
      return "systemTools";
    case "instruction files":
      return "memoryFiles";
    case "skills":
      return "skills";
    case "messages":
      return "messages";
    default:
      return null;
  }
}

/**
 * 解析 omp `/context` 的纯文字输出(`slash-commands/helpers/context-report.ts`,2026-12 核对 omp 19.8):
 * 头一行 `Context window: 100000 tokens (19% used)`,下面每类一行 `  System prompt    [███░░] 5%  4610 tokens`
 * (0 的不列),最后是 `Auto-compact buf` 和 `Free`。它不报已用总数和模型名,已用 = 各类之和。
 * 没有头一行就是 null。
 */
export function parseContextReport(text: string): ContextBreakdownInfo | null {
  const header = /^\s*Context window:\s*(\d+)\s*tokens\b/im.exec(text);
  if (header === null) return null;
  const size = Number(header[1]);
  const categories: Array<{ key: CategoryKey; label: string; tokens: number }> = [];
  let free: number | undefined;
  let reserved: number | undefined;
  for (const line of text.split("\n")) {
    const row = /^\s+(.+?)\s+\[[^\]]*\]\s+\d+%\s+(\d+)\s+tokens\s*$/.exec(line);
    if (row === null) continue;
    const label = row[1]!.trim();
    const tokens = Number(row[2]);
    const key = ompCategoryOf(label);
    if (key === "free") free = tokens;
    else if (key === "reserved") reserved = tokens;
    else categories.push({ key, label, tokens });
  }
  return {
    categories,
    used: categories.reduce((sum, entry) => sum + entry.tokens, 0),
    size: size > 0 ? size : null,
    ...(free === undefined ? {} : { free }),
    ...(reserved === undefined ? {} : { reserved }),
  };
}

/**
 * 解析 Claude Code `/context`(SDK 模式下是 Markdown)的输出:`**Tokens:** 13.2k / 1m (1%)` 和
 * "Estimated usage by category" 表格。同一个 id 的几行合成一行(例如 System tools (deferred) 和 MCP tools (deferred));
 * 延迟加载的工具不在已用里,界面单独写。没有 Tokens 这一行(格式变了、或者是别的输出)就是 null。
 */
export function parseContextMarkdown(text: string): ContextBreakdownInfo | null {
  if (!/context usage/i.test(text)) return null;
  const tokens = /\*\*Tokens:\*\*\s*([^/\n]+?)\s*\/\s*([^\s(\n]+)/i.exec(text);
  const used = tokens === null ? null : parseContextTokens(tokens[1]!);
  if (tokens === null || used === null) return null;
  const size = parseContextTokens(tokens[2]!);
  const model = /\*\*Model:\*\*\s*([^\n]+)/i.exec(text)?.[1]?.trim();

  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^#+\s*estimated usage by category/i.test(line.trim()));
  const categories: Array<{ key: CategoryKey; label: string; tokens: number }> = [];
  let free: number | undefined;
  let reserved: number | undefined;
  if (start >= 0) {
    for (const line of lines.slice(start + 1)) {
      if (/^#+\s/.test(line.trim())) break;
      const cells = cellsOf(line);
      if (cells === null || cells.length < 2) continue;
      const [label, value] = cells as [string, string];
      if (/^-+$/.test(value.replace(/:/g, "")) || /^category$/i.test(label)) continue;
      const count = parseContextTokens(value);
      if (count === null || label === "") continue;
      const key = categoryOf(label);
      if (key === "free") free = count;
      else if (key === "reserved") reserved = count;
      else {
        const same = key === null ? undefined : categories.find((entry) => entry.key === key);
        if (same !== undefined) same.tokens += count;
        else categories.push({ key, label, tokens: count });
      }
    }
  }
  return {
    categories,
    used,
    size,
    ...(free === undefined ? {} : { free }),
    ...(reserved === undefined ? {} : { reserved }),
    ...(model === undefined || model === "" ? {} : { model }),
  };
}
