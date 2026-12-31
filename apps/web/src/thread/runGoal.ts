import { isActiveRunStatus, isCompactRun, type Run } from "@zulv/contracts";

/**
 * 输入框上方要显示的目标:看正在跑的回合,没有就看最后一个跑过的。进行中只在回合跑着时算数;
 * 换了 Provider 之后,之前那个会话里的目标不再显示。
 */
export function currentGoal(
  runs: ReadonlyArray<Run>,
  agentId: string | null,
): NonNullable<Run["goal"]> | null {
  const run =
    runs.find((entry) => isActiveRunStatus(entry.status)) ??
    runs
      .filter(
        (entry) =>
          entry.status !== "queued" && entry.status !== "cancelled" && !isCompactRun(entry),
      )
      .sort((a, b) => b.ordinal - a.ordinal)[0];
  if (run?.goal === undefined || run.agentId !== agentId) return null;
  return run.goal.status === "paused" || isActiveRunStatus(run.status) ? run.goal : null;
}
