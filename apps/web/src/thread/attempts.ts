import { isActiveRunStatus, type ShellThread } from "@zulv/contracts";

export interface Attempt {
  readonly entry: ShellThread;
  /** 在这一组里的序号(从 1 起,按创建时间)。 */
  readonly index: number;
}

/** 同一批并行方案(共用 `parallelGroup`、同一个项目)里的所有线程,按创建时间排;不是并行方案或只剩一个返回空。 */
export function attemptsOf(threads: ReadonlyArray<ShellThread>, threadId: string): Attempt[] {
  const group = threads.find((entry) => entry.thread.id === threadId)?.thread;
  if (group?.parallelGroup === undefined) return [];
  const siblings = threads
    .filter(
      (entry) =>
        entry.thread.parallelGroup === group.parallelGroup &&
        entry.thread.projectId === group.projectId,
    )
    .toSorted(
      (a, b) =>
        a.thread.createdAt.localeCompare(b.thread.createdAt) ||
        a.thread.id.localeCompare(b.thread.id),
    );
  return siblings.length < 2 ? [] : siblings.map((entry, i) => ({ entry, index: i + 1 }));
}

export type AttemptStatus = "running" | "done" | "failed" | "idle";

/** 一个方案现在的状态:还在跑 / 跑完了 / 失败或被停了 / 还没跑过。 */
export function attemptStatus({ latestRun }: ShellThread): AttemptStatus {
  if (latestRun === null) return "idle";
  if (isActiveRunStatus(latestRun.status) || latestRun.status === "queued") return "running";
  return latestRun.status === "completed" ? "done" : "failed";
}
