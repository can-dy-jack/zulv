import type { ContextUsage, Run, TurnItem } from "@zulv/contracts";
import { isActiveRunStatus, isCompactRun } from "@zulv/contracts";

/** 照 ACP 的建议:80% 起提示、90% 起建议压缩。 */
export const WARN_PERCENT = 80;
export const DANGER_PERCENT = 90;

export type ContextLevel = "ok" | "warn" | "danger";

/** 已用百分比(0–100,取整);窗口大小不知道就是 null。 */
export function contextPercent(context: Pick<ContextUsage, "used" | "size"> | undefined) {
  if (context === undefined || context.size === null || context.size <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((context.used / context.size) * 100)));
}

export const contextLevel = (percent: number | null): ContextLevel =>
  percent === null
    ? "ok"
    : percent >= DANGER_PERCENT
      ? "danger"
      : percent >= WARN_PERCENT
        ? "warn"
        : "ok";

/** 最近一次压缩(时间线里的 compaction 条目),没有就是 undefined。 */
export const latestCompaction = (items: ReadonlyArray<TurnItem>): TurnItem | undefined =>
  items.findLast((item) => item.type === "compaction");

/** 压缩按钮的状态:可以点、要排队、已经排了或正在压缩、还没有可压缩的内容。 */
export function compactState(runs: ReadonlyArray<Run>): "ready" | "queue" | "pending" | "empty" {
  if (
    runs.some(
      (run) => isCompactRun(run) && (run.status === "queued" || isActiveRunStatus(run.status)),
    )
  )
    return "pending";
  if (!runs.some((run) => run.status === "completed" && !isCompactRun(run))) return "empty";
  return runs.some((run) => isActiveRunStatus(run.status) || run.status === "queued")
    ? "queue"
    : "ready";
}
