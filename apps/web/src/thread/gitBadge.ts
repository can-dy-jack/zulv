import type { GitOperation, GitStatus } from "@zulv/contracts";

/** 有改动的文件数(同一个文件又暂存又改过只算一个);文件列表被截断时用各类计数的和兜底。 */
export function changedFiles(status: GitStatus): number {
  if (!status.truncated) return status.files.length;
  const { staged, unstaged, untracked, conflicted } = status.counts;
  return Math.max(status.files.length, staged + unstaged + untracked + conflicted);
}

/** 顶栏上的分支名:HEAD 分离时是 `HEAD <短提交号>`,worktree 线程在状态还没到时先用建线程时记下的分支。 */
export function branchLabel(status: GitStatus | null, fallback: string | undefined): string | null {
  if (status === null) return fallback ?? null;
  if (status.branch !== null) return status.branch;
  return status.head === null ? (fallback ?? null) : `HEAD ${status.head}`;
}

/** 领先、落后 upstream 的箭头文字;没有 upstream 或两边一致时为 null。 */
export function aheadBehindText(status: GitStatus): string | null {
  const { ahead, behind } = status;
  if (ahead === null || behind === null || (ahead === 0 && behind === 0)) return null;
  return [ahead > 0 ? `↑${ahead}` : "", behind > 0 ? `↓${behind}` : ""].filter(Boolean).join(" ");
}

/** 进行中的操作对应 `thread.header.operation.*` 的文案 key。 */
export const OPERATION_KEYS = {
  merge: "merge",
  rebase: "rebase",
  "cherry-pick": "cherryPick",
  revert: "revert",
} as const satisfies Record<GitOperation, string>;
