import { isActiveRunStatus, type Run } from "@zulv/contracts";

export interface ShownGoal {
  /** 记着这个目标的回合:暂停、取消都对它操作。 */
  readonly runId: string;
  readonly objective: string;
  readonly paused: boolean;
  /** 暂停时"继续"要发的命令。 */
  readonly resume: string;
}

/**
 * 输入框上方要显示的目标:看最近一个记过目标的回合。回合在跑是进行中;正常完成就是目标结束了;停止或失败是
 * 暂停,中间聊别的也一直在,直到继续、取消或设了新目标。换了 Provider 后不显示。
 */
export function currentGoal(runs: ReadonlyArray<Run>, agentId: string | null): ShownGoal | null {
  const run = runs
    .filter(
      (entry) =>
        entry.goal !== undefined && entry.status !== "queued" && entry.status !== "cancelled",
    )
    .sort((a, b) => b.ordinal - a.ordinal)[0];
  const goal = run?.goal;
  if (run === undefined || goal === undefined || goal.dropped === true) return null;
  // 刚建的回合还没有 `agentId`
  if (run.agentId !== undefined && run.agentId !== agentId) return null;
  if (run.status === "completed") return null;
  return {
    runId: run.id,
    objective: goal.objective,
    paused: !isActiveRunStatus(run.status),
    resume: goal.resume ?? `/goal ${goal.objective}`,
  };
}
