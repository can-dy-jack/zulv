import type {
  Command,
  RunDigest,
  ThreadProjection,
  ThreadSearchResult,
  ThreadStreamItem,
  TurnDiff,
  TurnItem,
} from "@zulv/contracts";
import { ConnectionLost, type Connection, type SubscriptionSpec } from "./connection.ts";
import { applyEvent, mergeItems } from "./reducer.ts";
import { createStore, type Store } from "./store.ts";

export interface ThreadState {
  /** 长对话分页:`turnItems` 只有已加载的 run 的条目(每个 run 要么完整、要么一条都没有)。 */
  readonly projection: ThreadProjection | null;
  /** 有条目但还没加载的 run(按时间顺序,带目录用的摘要);用 `loadRuns` 按需取。 */
  readonly olderRuns: ReadonlyArray<RunDigest>;
  /** `olderRuns` 的 run id。 */
  readonly olderRunIds: ReadonlySet<string>;
  /** 已应用的最后一个事件序号;下次订阅用它续传。 */
  readonly sequence: number;
  /** 订阅是否已与服务端同步。与"连接是否正常"是两件事。 */
  readonly synced: boolean;
  readonly error: string | null;
  /** 已发出但结果未知的命令(连接断了)。用同一个 commandId 重试是安全的。 */
  readonly unconfirmed: ReadonlyArray<Command>;
  /** 最近一条被服务端拒绝的命令的原因。 */
  readonly commandError: string | null;
  /** 线程已被删除(收到了 thread.deleted)。 */
  readonly deleted: boolean;
  /** 服务端说没有这个线程(地址里的线程 id 过期了,或线程已在别处删除)。 */
  readonly notFound: boolean;
}

export const initialThreadState: ThreadState = {
  projection: null,
  olderRuns: [],
  olderRunIds: new Set(),
  sequence: 0,
  synced: false,
  error: null,
  unconfirmed: [],
  commandError: null,
  deleted: false,
  notFound: false,
};

const withOlderRuns = (olderRuns: ReadonlyArray<RunDigest>) => ({
  olderRuns,
  olderRunIds: new Set(olderRuns.map((digest) => digest.runId)),
});

/**
 * 投影和游标必须在同一次赋值里更新:游标先走而数据没跟上,重连后就会永久漏掉一段。
 * 还没加载的 run 的条目事件直接丢掉(加载时服务端给的是最新的),保证已加载的 run 都是完整的;
 * 按 run id 而不是 ordinal 游标判断,因为回退之后新 run 的条目 ordinal 可能比游标还小。
 */
export function applyItem(state: ThreadState, item: ThreadStreamItem): ThreadState {
  if (item.kind === "snapshot")
    return {
      ...state,
      projection: item.projection,
      sequence: item.snapshotSequence,
      ...withOlderRuns(item.olderRuns),
    };
  if (state.projection === null || item.sequence <= state.sequence) return state;
  const { event } = item;
  if (event.type === "thread.deleted") return { ...state, deleted: true, sequence: item.sequence };
  if (event.type === "turn-item.updated" && state.olderRunIds.has(event.payload.runId))
    return { ...state, sequence: item.sequence };
  const next = {
    ...state,
    projection: applyEvent(state.projection, event),
    sequence: item.sequence,
  };
  if (event.type !== "thread.rewound" || state.olderRuns.length === 0) return next;
  const removed = new Set(event.payload.runIds);
  return {
    ...next,
    ...withOlderRuns(state.olderRuns.filter((digest) => !removed.has(digest.runId))),
  };
}

/**
 * 并入分页取回的早期回合:只收当时仍未加载的 run(请求途中回退掉的、新快照里已经带上的都不收),
 * 收下的从 `olderRuns` 里去掉。`runIds` 里有、却没取回条目的 run 视为已经没有条目,一并去掉。
 */
export function applyHistory(
  state: ThreadState,
  page: { readonly items: ReadonlyArray<TurnItem>; readonly runIds: ReadonlyArray<string> },
): ThreadState {
  if (state.projection === null) return state;
  const loaded = new Set(page.runIds.filter((runId) => state.olderRunIds.has(runId)));
  if (loaded.size === 0) return state;
  return {
    ...state,
    projection: {
      ...state.projection,
      turnItems: mergeItems(
        state.projection.turnItems,
        page.items.filter((item) => loaded.has(item.runId)),
      ),
    },
    ...withOlderRuns(state.olderRuns.filter((digest) => !loaded.has(digest.runId))),
  };
}

export interface ThreadStore {
  readonly store: Store<ThreadState>;
  send(command: Command): Promise<void>;
  retry(commandId: string): Promise<void>;
  getTurnDiff(runId: string, path?: string): Promise<TurnDiff>;
  /** 加载这些早期 run 的条目(分页,见 `olderRuns`);已加载、不存在的跳过,同一个 run 不会重复请求。 */
  readonly loadRuns: (runIds: ReadonlyArray<string>) => Promise<void>;
  /** 把剩下的早期回合全部加载(导出时用)。 */
  readonly loadAllHistory: () => Promise<void>;
  /** 对话内查找(服务端在全部条目的原文里数命中,包括还没加载的)。 */
  readonly search: (query: string) => Promise<ThreadSearchResult>;
  /** 开始订阅;返回停止函数。副作用放在这里,方便在 React effect 里调用。 */
  start(): () => void;
}

export function createThreadStore(connection: Connection, threadId: string): ThreadStore {
  const store = createStore<ThreadState>(initialThreadState);

  const spec: SubscriptionSpec = {
    method: "subscribeThread",
    params: () => {
      const { sequence } = store.getState();
      return sequence > 0 ? { threadId, afterSequence: sequence } : { threadId };
    },
    onItem: (item) => store.setState((state) => applyItem(state, item as ThreadStreamItem)),
    onStatus: (status, error) =>
      store.setState((state) => ({
        ...state,
        synced: status === "live",
        error: status === "failed" ? (error?.message ?? "Subscription failed.") : null,
        notFound: status === "failed" && error?.code === "not_found",
      })),
  };

  async function send(command: Command): Promise<void> {
    store.setState((state) => ({ ...state, commandError: null }));
    const settle = (commandError: string | null) =>
      store.setState((state) => ({
        ...state,
        commandError,
        unconfirmed: state.unconfirmed.filter((c) => c.commandId !== command.commandId),
      }));
    try {
      await connection.request("dispatchCommand", command);
      settle(null);
    } catch (error) {
      if (error instanceof ConnectionLost) {
        // 只有连接断了、结果不知道的命令才进 unconfirmed(界面据此给出"未确认"提示);
        // 正常在途的命令不算,否则每次发命令提示都会闪一下
        store.setState((state) => ({
          ...state,
          unconfirmed: [
            ...state.unconfirmed.filter((c) => c.commandId !== command.commandId),
            command,
          ],
        }));
        return; // 等用户重试
      }
      settle(error instanceof Error ? error.message : String(error));
    }
  }

  // 一次最多问这么多个 run(服务端还会按大小截断,剩下的接着问)
  const MAX_RUNS_PER_REQUEST = 200;
  const pending = new Map<string, Promise<void>>();

  async function fetchRuns(runIds: ReadonlyArray<string>): Promise<void> {
    let rest = runIds;
    while (rest.length > 0) {
      const page = await connection.request("getThreadItems", {
        threadId,
        runIds: rest.slice(0, MAX_RUNS_PER_REQUEST),
      });
      // 一个都没取到:这些 run 已经没有条目(服务端至少会给一个),从待加载里去掉,不再问
      const answered = page.runIds.length === 0 ? rest.slice(0, MAX_RUNS_PER_REQUEST) : page.runIds;
      store.setState((state) => applyHistory(state, { items: page.items, runIds: answered }));
      const done = new Set(answered);
      const { olderRunIds } = store.getState();
      rest = rest.filter((runId) => !done.has(runId) && olderRunIds.has(runId));
    }
  }

  function loadRuns(runIds: ReadonlyArray<string>): Promise<void> {
    const { olderRunIds } = store.getState();
    const fresh = runIds.filter((runId) => olderRunIds.has(runId) && !pending.has(runId));
    if (fresh.length > 0) {
      const request = fetchRuns(fresh).finally(() => {
        for (const runId of fresh) if (pending.get(runId) === request) pending.delete(runId);
      });
      for (const runId of fresh) pending.set(runId, request);
    }
    const waits = new Set(runIds.flatMap((runId) => pending.get(runId) ?? []));
    return Promise.all(waits).then(() => undefined);
  }

  return {
    store,
    send,
    loadRuns,
    loadAllHistory: () => loadRuns(store.getState().olderRuns.map((digest) => digest.runId)),
    search: (query) => connection.request("searchThread", { threadId, query }),
    async retry(commandId) {
      const command = store.getState().unconfirmed.find((c) => c.commandId === commandId);
      if (command !== undefined) await send(command);
    },
    getTurnDiff: (runId, path) =>
      connection.request("getTurnDiff", {
        threadId,
        runId,
        ...(path === undefined ? {} : { path }),
      }),
    start: () => connection.subscribe(spec),
  };
}
