import {
  DEFAULT_BROWSER_AGENT,
  DEFAULT_KEEP_AWAKE,
  DEFAULT_AUTO_COMPACT_PERCENT,
  DEFAULT_AUTO_SETTLE_DAYS,
  DEFAULT_PROMPT_SUGGESTIONS,
  DEFAULT_RESPONSE_STREAMING,
  DEFAULT_WORKTREE_CLEANUP_DAYS,
  type BrowserAgentMode,
  type ResponseStreaming,
  type ServerSettings,
} from "@zulv/contracts";
import type { Db } from "./db.ts";

const AUTO_SETTLE_KEY = "auto_settle_days";
const WORKTREE_CLEANUP_KEY = "worktree_cleanup_days";
const RESPONSE_STREAMING_KEY = "response_streaming";
const AUTO_COMPACT_KEY = "auto_compact_percent";
const BROWSER_AGENT_KEY = "browser_agent";
const PROMPT_SUGGESTIONS_KEY = "prompt_suggestions";
const KEEP_AWAKE_KEY = "keep_awake";

const readMeta = (db: Db, key: string): string | undefined =>
  (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)
    ?.value;

const writeMeta = (db: Db, key: string, value: string): void => {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
};

export function getResponseStreaming(db: Db): ResponseStreaming {
  const value = readMeta(db, RESPONSE_STREAMING_KEY);
  return value === "realtime" || value === "paragraph" ? value : DEFAULT_RESPONSE_STREAMING;
}

/** 兜底自动压缩的阈值(百分比);0 = 关闭。 */
export function getAutoCompactPercent(db: Db): number {
  const value = Number(readMeta(db, AUTO_COMPACT_KEY) ?? Number.NaN);
  return Number.isInteger(value) && (value === 0 || (value >= 50 && value <= 95))
    ? value
    : DEFAULT_AUTO_COMPACT_PERCENT;
}

/** agent 能不能控制内置浏览器、能打开哪些地址。 */
export function getBrowserAgent(db: Db): BrowserAgentMode {
  const value = readMeta(db, BROWSER_AGENT_KEY);
  return value === "off" || value === "local" || value === "any" ? value : DEFAULT_BROWSER_AGENT;
}

export function getPromptSuggestions(db: Db): boolean {
  const value = readMeta(db, PROMPT_SUGGESTIONS_KEY);
  return value === "on" ? true : value === "off" ? false : DEFAULT_PROMPT_SUGGESTIONS;
}

export function getKeepAwake(db: Db): boolean {
  const value = readMeta(db, KEEP_AWAKE_KEY);
  return value === "on" ? true : value === "off" ? false : DEFAULT_KEEP_AWAKE;
}

export function getServerSettings(db: Db): ServerSettings {
  const days = Number(readMeta(db, AUTO_SETTLE_KEY) ?? Number.NaN);
  const cleanupDays = Number(readMeta(db, WORKTREE_CLEANUP_KEY) ?? Number.NaN);
  return {
    autoSettleDays: Number.isInteger(days) && days >= 0 ? days : DEFAULT_AUTO_SETTLE_DAYS,
    worktreeCleanupDays:
      Number.isInteger(cleanupDays) && cleanupDays >= 0
        ? cleanupDays
        : DEFAULT_WORKTREE_CLEANUP_DAYS,
    responseStreaming: getResponseStreaming(db),
    autoCompactPercent: getAutoCompactPercent(db),
    browserAgent: getBrowserAgent(db),
    promptSuggestions: getPromptSuggestions(db),
    keepAwake: getKeepAwake(db),
  };
}

export function updateServerSettings(db: Db, input: Partial<ServerSettings>): ServerSettings {
  if (input.autoSettleDays !== undefined)
    writeMeta(db, AUTO_SETTLE_KEY, String(input.autoSettleDays));
  if (input.worktreeCleanupDays !== undefined)
    writeMeta(db, WORKTREE_CLEANUP_KEY, String(input.worktreeCleanupDays));
  if (input.responseStreaming !== undefined)
    writeMeta(db, RESPONSE_STREAMING_KEY, input.responseStreaming);
  if (input.autoCompactPercent !== undefined)
    writeMeta(db, AUTO_COMPACT_KEY, String(input.autoCompactPercent));
  if (input.browserAgent !== undefined) writeMeta(db, BROWSER_AGENT_KEY, input.browserAgent);
  if (input.promptSuggestions !== undefined)
    writeMeta(db, PROMPT_SUGGESTIONS_KEY, input.promptSuggestions ? "on" : "off");
  if (input.keepAwake !== undefined) writeMeta(db, KEEP_AWAKE_KEY, input.keepAwake ? "on" : "off");
  return getServerSettings(db);
}
