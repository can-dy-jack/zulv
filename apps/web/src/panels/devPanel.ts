import type { DiagnosticsOutboxEffect } from "@zulv/contracts";

export type ShellSyncState = "live" | "syncing" | "failed";

/** shell 订阅的真实状态:连接 open 只代表能发 RPC,不代表事件流已经接上。 */
export const shellSyncState = (synced: boolean, error: string | null): ShellSyncState => {
  if (synced) return "live";
  return error === null ? "syncing" : "failed";
};

/** dev 面板里的紧凑时长:42s、3m7s、2h5m、1d3h。 */
export function formatCompactDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}

export const durationSince = (iso: string, now = Date.now()): string =>
  formatCompactDuration(now - Date.parse(iso));

/** 还没到重试时间的 pending 不算"卡住";它只是按计划稍后再试。 */
export const pendingIsDue = (effect: DiagnosticsOutboxEffect, now = Date.now()): boolean =>
  Date.parse(effect.availableAt) <= now;
