import { isActiveRunStatus, threadActivityAt, type ShellThread } from "@zulv/contracts";
import { randomUUID } from "node:crypto";
import type { Db } from "../persistence/db.ts";
import { loadShell } from "../orchestration/projection.ts";
import { getServerSettings } from "../persistence/settings.ts";
import { CommandRejected, type Sink } from "../orchestration/sink.ts";

export const AUTO_SETTLE_INTERVAL_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 该收纳的线程:还没收纳、没置顶、没有在跑、最近活动早于 `cutoff`、没有活着的终端。排队中的 run 由 decide 把关。 */
export function pickAutoSettleCandidates(
  threads: ReadonlyArray<ShellThread>,
  cutoff: string,
  hasLiveTerminal: (threadId: string) => boolean,
): ShellThread[] {
  return threads.filter(
    ({ thread, latestRun }) =>
      thread.settledAt === undefined &&
      thread.pinnedAt === undefined &&
      (latestRun === null || !isActiveRunStatus(latestRun.status)) &&
      threadActivityAt(thread, latestRun) < cutoff &&
      !hasLiveTerminal(thread.id),
  );
}

/** 按设置里的天数,定期把不活跃的线程收纳起来;关闭(0 天)时什么也不做。返回收纳的线程数。 */
export function sweepAutoSettle(
  db: Db,
  sink: Pick<Sink, "dispatch">,
  hasLiveTerminal: (threadId: string) => boolean,
  nowMs = Date.now(),
): number {
  const { autoSettleDays } = getServerSettings(db);
  if (autoSettleDays === 0) return 0;
  const cutoff = new Date(nowMs - autoSettleDays * DAY_MS).toISOString();
  let settled = 0;
  for (const { thread } of pickAutoSettleCandidates(
    loadShell(db).threads,
    cutoff,
    hasLiveTerminal,
  )) {
    try {
      sink.dispatch({
        type: "thread.settle",
        commandId: `auto-settle:${thread.id}:${randomUUID()}`,
        threadId: thread.id,
        ifIdleBefore: cutoff,
      });
      settled += 1;
    } catch (error) {
      if (!(error instanceof CommandRejected)) throw error;
    }
  }
  return settled;
}

export function startAutoSettle(
  db: Db,
  sink: Pick<Sink, "dispatch">,
  hasLiveTerminal: (threadId: string) => boolean,
  intervalMs = AUTO_SETTLE_INTERVAL_MS,
): () => void {
  const run = () => {
    try {
      sweepAutoSettle(db, sink, hasLiveTerminal);
    } catch (error) {
      console.error("[server] auto-settle failed:", error);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
