import { isCompactRun, type RunStatus, type ShellStreamItem } from "@zulv/contracts";

export type NotificationKind = "completed" | "failed" | "approval";

export const NOTIFICATION_KINDS: ReadonlyArray<NotificationKind> = [
  "completed",
  "failed",
  "approval",
];

export interface NotificationEvent {
  readonly kind: NotificationKind;
  readonly threadId: string;
  readonly runId: string;
  /** 失败时 run 记下的原因。 */
  readonly error?: string;
}

/** 事件发生得比现在早这么久就不通知了(断线重连后补发的历史不刷屏)。 */
export const MAX_EVENT_AGE_MS = 60_000;
/** 最多记住多少个 run 的最近状态。 */
export const MAX_TRACKED_RUNS = 500;

const KIND_OF_STATUS: Partial<Record<RunStatus, NotificationKind>> = {
  completed: "completed",
  failed: "failed",
  waiting: "approval",
};

export interface NotificationDetector {
  /** 喂一条壳流条目,返回这条条目触发的通知(通常 0 或 1 个)。 */
  observe(item: ShellStreamItem): ReadonlyArray<NotificationEvent>;
}

/**
 * 从壳流里认出该通知的时刻:一个 run 的状态相对上次记录变成 completed / failed / waiting(需要审批)。
 * 快照只用来记下当前状态,不触发通知;被用户停止(interrupted)、排队取消、压缩 run 都不通知;
 * 同线程还有排队的消息时完成不通知(马上会接着跑下一条)。
 */
export function createNotificationDetector(
  options: { readonly now?: () => number } = {},
): NotificationDetector {
  const now = options.now ?? Date.now;
  const statuses = new Map<string, RunStatus>();
  const queued = new Map<string, Set<string>>();

  const remember = (runId: string, status: RunStatus) => {
    statuses.delete(runId);
    statuses.set(runId, status);
    if (statuses.size > MAX_TRACKED_RUNS) statuses.delete(statuses.keys().next().value!);
  };
  const trackQueue = (threadId: string, runId: string, status: RunStatus) => {
    const ids = queued.get(threadId) ?? new Set<string>();
    if (status === "queued") ids.add(runId);
    else ids.delete(runId);
    if (ids.size === 0) queued.delete(threadId);
    else queued.set(threadId, ids);
  };

  return {
    observe(item) {
      if (item.kind === "snapshot") {
        statuses.clear();
        queued.clear();
        for (const { latestRun } of item.shell.threads)
          if (latestRun !== null) remember(latestRun.id, latestRun.status);
        return [];
      }
      if (item.kind !== "event") return [];
      const { event } = item;
      if (event.type === "thread.deleted") {
        queued.delete(event.threadId);
        return [];
      }
      if (event.type !== "run.created" && event.type !== "run.updated") return [];
      const run = event.payload;
      if (isCompactRun(run)) return [];
      trackQueue(event.threadId, run.id, run.status);
      const previous = statuses.get(run.id);
      remember(run.id, run.status);
      const kind = KIND_OF_STATUS[run.status];
      if (kind === undefined || previous === run.status) return [];
      if (now() - Date.parse(event.occurredAt) > MAX_EVENT_AGE_MS) return [];
      if (kind === "completed" && queued.has(event.threadId)) return [];
      return [
        {
          kind,
          threadId: event.threadId,
          runId: run.id,
          ...(kind === "failed" && run.error !== null ? { error: run.error } : {}),
        },
      ];
    },
  };
}
