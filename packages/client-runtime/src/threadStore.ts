import type { Command, ThreadProjection, ThreadStreamItem, TurnDiff } from "@zulv/contracts";
import { ConnectionLost, type Connection, type SubscriptionSpec } from "./connection.ts";
import { applyEvent } from "./reducer.ts";
import { createStore, type Store } from "./store.ts";

export interface ThreadState {
  readonly projection: ThreadProjection | null;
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
  sequence: 0,
  synced: false,
  error: null,
  unconfirmed: [],
  commandError: null,
  deleted: false,
  notFound: false,
};

/** 投影和游标必须在同一次赋值里更新:游标先走而数据没跟上,重连后就会永久漏掉一段。 */
export function applyItem(state: ThreadState, item: ThreadStreamItem): ThreadState {
  if (item.kind === "snapshot")
    return { ...state, projection: item.projection, sequence: item.snapshotSequence };
  if (state.projection === null || item.sequence <= state.sequence) return state;
  if (item.event.type === "thread.deleted")
    return { ...state, deleted: true, sequence: item.sequence };
  return {
    ...state,
    projection: applyEvent(state.projection, item.event),
    sequence: item.sequence,
  };
}

export interface ThreadStore {
  readonly store: Store<ThreadState>;
  send(command: Command): Promise<void>;
  retry(commandId: string): Promise<void>;
  getTurnDiff(runId: string): Promise<TurnDiff>;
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

  return {
    store,
    send,
    async retry(commandId) {
      const command = store.getState().unconfirmed.find((c) => c.commandId === commandId);
      if (command !== undefined) await send(command);
    },
    getTurnDiff: (runId) => connection.request("getTurnDiff", { threadId, runId }),
    start: () => connection.subscribe(spec),
  };
}
