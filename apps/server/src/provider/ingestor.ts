import type { DomainEvent, MessageRef, TurnItem } from "@zulv/contracts";
import { nowIso, type Db } from "../db.ts";
import { messageText } from "../messages.ts";
import { promoteNextQueued } from "../decide.ts";
import {
  getThread,
  listRunItems,
  listRunRequests,
  loadProjection,
  maxTurnItemOrdinal,
} from "../projection.ts";
import { getProject } from "../projects.ts";
import type { Sink } from "../sink.ts";
import type { AdapterEvent } from "@zulv/provider-core/server/adapter";

export interface IngestorOptions {
  readonly db: Db;
  readonly sink: Sink;
  /** 文本增量合并后写库的间隔。 */
  readonly flushMs?: number;
}

type TerminalStatus = "completed" | "interrupted" | "failed";

interface RunState {
  readonly threadId: string;
  readonly runId: string;
  nextOrdinal: number;
  readonly items: Map<string, TurnItem>;
  readonly dirty: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
}

const isText = (item: TurnItem) => item.type === "assistant_message" || item.type === "reasoning";

/**
 * AdapterEvent → 领域事件。provider 的 id 只是引用,应用自己的 id 是主键:
 * turnItemId = runId + ":" + nativeKey,requestId 同理。
 */
export function createIngestor({ db, sink, flushMs = 50 }: IngestorOptions) {
  const runs = new Map<string, RunState>();

  function ensureState(threadId: string, runId: string): RunState {
    let state = runs.get(runId);
    if (state === undefined) {
      state = {
        threadId,
        runId,
        nextOrdinal: maxTurnItemOrdinal(db, threadId) + 1,
        items: new Map(),
        dirty: new Set(),
        timer: null,
      };
      runs.set(runId, state);
    }
    return state;
  }

  function drop(state: RunState): void {
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    runs.delete(state.runId);
  }

  const itemEvent = (item: TurnItem, at: string): DomainEvent => ({
    type: "turn-item.updated",
    threadId: item.threadId,
    occurredAt: at,
    payload: item,
  });

  function touch(state: RunState, key: string, item: TurnItem): void {
    state.items.set(key, { ...item, updatedAt: nowIso() });
    state.dirty.add(key);
  }

  function upsert(
    state: RunState,
    key: string,
    fields: Pick<TurnItem, "type" | "status" | "text" | "tool"> & { message?: MessageRef },
  ): void {
    const existing = state.items.get(key);
    touch(
      state,
      key,
      existing === undefined
        ? {
            id: `${state.runId}:${key}`,
            threadId: state.threadId,
            runId: state.runId,
            ordinal: state.nextOrdinal++,
            updatedAt: "",
            ...fields,
          }
        : { ...existing, ...fields },
    );
  }

  /** 新的一段开始时,上一段文本就结束了。 */
  function settleText(state: RunState, exceptKey: string): void {
    for (const [key, item] of state.items) {
      if (key !== exceptKey && isText(item) && item.status === "running")
        touch(state, key, { ...item, status: "completed" });
    }
  }

  function takeDirtyEvents(state: RunState): DomainEvent[] {
    const at = nowIso();
    const events = [...state.dirty].flatMap((key) => {
      const item = state.items.get(key);
      return item === undefined ? [] : [itemEvent(item, at)];
    });
    state.dirty.clear();
    return events;
  }

  function flush(state: RunState): void {
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    if (state.dirty.size === 0) return;
    const written = sink.writeIfRunActive(state.threadId, state.runId, () => ({
      events: takeDirtyEvents(state),
    }));
    if (!written) drop(state);
  }

  function scheduleFlush(state: RunState): void {
    if (state.timer !== null) return;
    state.timer = setTimeout(() => flush(state), flushMs);
  }

  function finish(
    threadId: string,
    runId: string,
    status: TerminalStatus,
    options: { error: string | null; errorItemText?: string; errorItemMessage?: MessageRef },
  ): void {
    const state = ensureState(threadId, runId);
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    sink.writeIfRunActive(threadId, runId, (run) => {
      const at = nowIso();
      // 服务端重启后内存里没有条目:把库里还在 running 的补进来一并收尾
      for (const item of listRunItems(db, runId)) {
        if (item.status === "running" && ![...state.items.values()].some((i) => i.id === item.id))
          touch(state, item.id, item);
      }
      for (const [key, item] of state.items) {
        if (item.status !== "running") continue;
        const settled = isText(item) || status === "completed" ? "completed" : ("failed" as const);
        touch(state, key, { ...item, status: settled });
      }
      if (options.errorItemText !== undefined)
        upsert(state, `error:${state.nextOrdinal}`, {
          type: "error",
          status: "failed",
          text: options.errorItemText,
          ...(options.errorItemMessage === undefined ? {} : { message: options.errorItemMessage }),
          tool: null,
        });
      const events: DomainEvent[] = takeDirtyEvents(state);
      for (const request of listRunRequests(db, runId)) {
        if (request.status === "pending")
          events.push({
            type: "runtime-request.updated",
            threadId,
            occurredAt: at,
            payload: { ...request, status: "cancelled" },
          });
      }
      events.push({
        type: "run.updated",
        threadId,
        occurredAt: at,
        payload: { ...run, status, completedAt: at, error: options.error },
      });
      // 队列里的下一条在同一个事务里接着开始
      const projection = loadProjection(db, threadId);
      const next =
        projection === null ? null : promoteNextQueued(projection, runId, at, state.nextOrdinal);
      events.push(...(next?.events ?? []));
      const thread = getThread(db, threadId);
      const project = thread === null ? null : getProject(db, thread.projectId);
      return {
        events,
        effects: [
          ...(project?.isGit === true ? [{ type: "checkpoint.capture" as const, runId }] : []),
          ...(next?.effects ?? []),
        ],
      };
    });
    drop(state);
  }

  return {
    /** 回合开始前登记,之后该 run 的 provider 事件才会被接收;过期事件一律丢弃。 */
    beginRun(threadId: string, runId: string): void {
      ensureState(threadId, runId);
    },

    handle(threadId: string, event: AdapterEvent): void {
      const state = runs.get(event.runId);
      if (state === undefined || state.threadId !== threadId) return;
      switch (event.type) {
        case "item.delta": {
          settleText(state, event.nativeKey);
          const existing = state.items.get(event.nativeKey);
          upsert(state, event.nativeKey, {
            type: event.itemType,
            status: "running",
            text: (existing?.text ?? "") + event.text,
            tool: null,
          });
          scheduleFlush(state);
          return;
        }
        case "item.updated":
          settleText(state, event.nativeKey);
          upsert(state, event.nativeKey, event.item);
          flush(state);
          return;
        case "request.opened":
          flush(state);
          sink.writeIfRunActive(threadId, event.runId, (run) => {
            const at = nowIso();
            return {
              events: [
                {
                  type: "runtime-request.updated",
                  threadId,
                  occurredAt: at,
                  payload: {
                    id: `${event.runId}:${event.nativeKey}`,
                    threadId,
                    runId: event.runId,
                    title: event.title,
                    options: event.options,
                    status: "pending",
                    selectedOptionId: null,
                  },
                },
                {
                  type: "run.updated",
                  threadId,
                  occurredAt: at,
                  payload: { ...run, status: "waiting" },
                },
              ],
            };
          });
          return;
        case "turn.terminal":
          finish(threadId, event.runId, event.status, {
            error: event.error,
            ...(event.status === "failed" && event.error !== null
              ? { errorItemText: event.error }
              : {}),
          });
          return;
      }
    },

    /** 回合之外的失败(spawn 失败、副作用永久失败、重启恢复):把 run 收尾并留下一条 error 条目。 */
    finishRun(
      threadId: string,
      runId: string,
      status: TerminalStatus,
      failure: string | MessageRef | null,
      options: { errorItem?: boolean } = {},
    ): void {
      const text = failure === null || typeof failure === "string" ? failure : messageText(failure);
      finish(threadId, runId, status, {
        error: text,
        ...(text !== null && options.errorItem !== false ? { errorItemText: text } : {}),
        ...(failure !== null && typeof failure !== "string" ? { errorItemMessage: failure } : {}),
      });
    },

    /** 往时间线里放一条说明性的 error 条目(如"会话上下文已重置")。 */
    notice(threadId: string, runId: string, message: MessageRef): void {
      const state = ensureState(threadId, runId);
      upsert(state, `notice:${state.nextOrdinal}`, {
        type: "notice",
        status: "completed",
        text: messageText(message),
        message,
        tool: null,
      });
      flush(state);
    },

    dispose(): void {
      for (const state of [...runs.values()]) drop(state);
    },
  };
}

export type Ingestor = ReturnType<typeof createIngestor>;
