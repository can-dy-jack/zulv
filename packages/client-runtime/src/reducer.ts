import { isShellVisibleRun, recordUsedAgent } from "@zulv/contracts";
import type {
  DomainEvent,
  Run,
  ShellSnapshot,
  ShellThread,
  ThreadProjection,
  TurnItem,
} from "@zulv/contracts";

/**
 * 只替换命中的那一个元素,其余元素保持同一个对象引用:渲染性能依赖这一点。
 * 找不到就追加;`compare` 给出时按它在有序位置插入(与服务端的查询排序一致)。
 */
export function upsert<T>(
  list: ReadonlyArray<T>,
  item: T,
  key: (value: T) => string,
  compare?: (a: T, b: T) => number,
): ReadonlyArray<T> {
  const id = key(item);
  const index = list.findIndex((value) => key(value) === id);
  if (index !== -1) {
    const next = list.slice();
    next[index] = item;
    return next;
  }
  if (compare === undefined) return [...list, item];
  const at = list.findIndex((value) => compare(value, item) > 0);
  return at === -1 ? [...list, item] : [...list.slice(0, at), item, ...list.slice(at)];
}

const byOrdinal = (a: { ordinal: number }, b: { ordinal: number }) => a.ordinal - b.ordinal;
const compareItems = (a: TurnItem, b: TurnItem) =>
  a.ordinal - b.ordinal || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * 把一批条目(分页取回的早期回合)有序并进已有列表:两边都按 (ordinal, id) 排好,已有的同 id 条目优先,
 * 已有条目保持原来的对象引用。
 */
export function mergeItems(
  list: ReadonlyArray<TurnItem>,
  incoming: ReadonlyArray<TurnItem>,
): ReadonlyArray<TurnItem> {
  if (incoming.length === 0) return list;
  const known = new Set(list.map((item) => item.id));
  const fresh = incoming.filter((item) => !known.has(item.id)).sort(compareItems);
  if (fresh.length === 0) return list;
  const merged: TurnItem[] = [];
  let i = 0;
  let j = 0;
  while (i < list.length || j < fresh.length) {
    if (j >= fresh.length || (i < list.length && compareItems(list[i]!, fresh[j]!) <= 0))
      merged.push(list[i++]!);
    else merged.push(fresh[j++]!);
  }
  return merged;
}

/** 纯函数:投影 + 事件 → 投影。必须与服务端的 applyEvent/loadProjection 保持一致。 */
export function applyEvent(projection: ThreadProjection, event: DomainEvent): ThreadProjection {
  switch (event.type) {
    case "thread.created":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.modelChanged":
    case "thread.thinkingLevelChanged":
    case "thread.ultracodeChanged":
    case "thread.runtimeModeChanged":
    case "thread.planModeChanged":
    case "thread.agentChanged":
    case "thread.contextWindowChanged":
    case "thread.speedChanged":
    case "thread.contextChanged":
    case "thread.promptSuggestionChanged":
    case "thread.titleChanged":
      return { ...projection, thread: event.payload };
    case "thread.deleted":
      // 线程没了:投影保持原样,由 store 标记 deleted
      return projection;
    case "thread.rewound": {
      const removed = new Set(event.payload.runIds);
      return {
        thread: event.payload.thread,
        runs: projection.runs.filter((run) => !removed.has(run.id)),
        turnItems: projection.turnItems.filter((item) => !removed.has(item.runId)),
        runtimeRequests: projection.runtimeRequests.filter(
          (request) => !removed.has(request.runId),
        ),
        checkpoints: projection.checkpoints.filter((checkpoint) => !removed.has(checkpoint.runId)),
      };
    }
    case "run.created":
    case "run.updated":
      return {
        ...projection,
        runs: upsert(projection.runs, event.payload, (r) => r.id, byOrdinal),
      };
    case "turn-item.updated":
      return {
        ...projection,
        turnItems: upsert(projection.turnItems, event.payload, (i) => i.id, compareItems),
      };
    case "runtime-request.updated":
      return {
        ...projection,
        runtimeRequests: upsert(projection.runtimeRequests, event.payload, (r) => r.id),
      };
    case "checkpoint.captured":
      return {
        ...projection,
        checkpoints: upsert(projection.checkpoints, event.payload, (c) => c.runId),
      };
  }
}

// 与服务端的 loadShell 一致:排队中和排队时被取消的 run 不算"最近一次"
const latest = (existing: Run | null, run: Run): Run | null => {
  if (!isShellVisibleRun(run)) return existing;
  return existing === null || run.ordinal >= existing.ordinal ? run : existing;
};

/** 侧栏用的线程列表:只关心线程创建、收纳、改名和 run 的状态变化。 */
export function applyShellEvent(shell: ShellSnapshot, event: DomainEvent): ShellSnapshot {
  switch (event.type) {
    case "thread.created":
      return {
        ...shell,
        threads: upsert<ShellThread>(
          shell.threads,
          { thread: event.payload, latestRun: null },
          (t) => t.thread.id,
        )
          .slice()
          .sort(newestFirst),
      };
    case "run.created":
    case "run.updated": {
      const existing = shell.threads.find((t) => t.thread.id === event.threadId);
      if (existing === undefined) return shell;
      const latestRun = latest(existing.latestRun, event.payload);
      const usedAgentIds =
        existing.latestRun !== null && event.payload.ordinal < existing.latestRun.ordinal
          ? existing.usedAgentIds
          : recordUsedAgent(existing.usedAgentIds, event.payload);
      if (latestRun === existing.latestRun && usedAgentIds === existing.usedAgentIds) return shell;
      return {
        ...shell,
        threads: upsert<ShellThread>(
          shell.threads,
          {
            ...existing,
            latestRun,
            ...(usedAgentIds === undefined ? {} : { usedAgentIds }),
          },
          (t) => t.thread.id,
        ),
      };
    }
    case "thread.settled":
    case "thread.unsettled":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.modelChanged":
    case "thread.thinkingLevelChanged":
    case "thread.ultracodeChanged":
    case "thread.runtimeModeChanged":
    case "thread.planModeChanged":
    case "thread.agentChanged":
    case "thread.contextWindowChanged":
    case "thread.speedChanged":
    case "thread.titleChanged": {
      const existing = shell.threads.find((t) => t.thread.id === event.threadId);
      if (existing === undefined) return shell;
      return {
        ...shell,
        threads: upsert<ShellThread>(
          shell.threads,
          { ...existing, thread: event.payload },
          (t) => t.thread.id,
        ),
      };
    }
    case "thread.rewound": {
      const existing = shell.threads.find((t) => t.thread.id === event.threadId);
      if (existing === undefined) return shell;
      // 最近一次 run 被丢弃了:先空着,紧跟着的 run.created 会补上
      const latestRun =
        existing.latestRun !== null && event.payload.runIds.includes(existing.latestRun.id)
          ? null
          : existing.latestRun;
      const usedAgentIds = event.payload.usedAgentIds;
      return {
        ...shell,
        threads: upsert<ShellThread>(
          shell.threads,
          {
            thread: event.payload.thread,
            latestRun,
            ...(usedAgentIds === undefined || usedAgentIds.length === 0 ? {} : { usedAgentIds }),
          },
          (t) => t.thread.id,
        ),
      };
    }
    case "thread.deleted":
      return { ...shell, threads: shell.threads.filter((t) => t.thread.id !== event.payload.id) };
    default:
      return shell;
  }
}

const newestFirst = (a: ShellThread, b: ShellThread) =>
  a.thread.updatedAt < b.thread.updatedAt
    ? 1
    : a.thread.updatedAt > b.thread.updatedAt
      ? -1
      : a.thread.id < b.thread.id
        ? -1
        : 1;
