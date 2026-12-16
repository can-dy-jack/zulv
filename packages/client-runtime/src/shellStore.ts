import type { Project, ShellSnapshot, ShellStreamItem } from "@zulv/contracts";
import type { Connection, SubscriptionSpec } from "./connection.ts";
import { applyShellEvent, upsert } from "./reducer.ts";
import { createStore, type Store } from "./store.ts";

export interface ShellState {
  readonly shell: ShellSnapshot;
  readonly sequence: number;
  readonly synced: boolean;
  readonly error: string | null;
}

export const initialShellState: ShellState = {
  shell: { projects: [], threads: [] },
  sequence: 0,
  synced: false,
  error: null,
};

export function applyShellItem(state: ShellState, item: ShellStreamItem): ShellState {
  if (item.kind === "snapshot")
    return { ...state, shell: item.shell, sequence: item.snapshotSequence };
  if (item.kind === "projects")
    return { ...state, shell: { ...state.shell, projects: item.projects } };
  if (item.sequence <= state.sequence) return state;
  return { ...state, shell: applyShellEvent(state.shell, item.event), sequence: item.sequence };
}

export interface ShellStore {
  readonly store: Store<ShellState>;
  addProject(path: string): Promise<Project>;
  /** 改项目的服务端设置(创建后命令、默认工作区模式),只动给定的字段。 */
  updateProject(params: {
    projectId: string;
    worktreeSetup?: string;
    worktreeCopy?: string;
    worktreeTeardown?: string;
    defaultThreadMode?: "local" | "worktree";
    iconPath?: string;
  }): Promise<Project>;
  /** 从 zulv 里移除项目(连同它的线程);`discardWorktrees` 时也删掉它的 worktree。 */
  removeProject(projectId: string, discardWorktrees: boolean): Promise<void>;
  /** 收纳/取消收纳线程(幂等)。 */
  settleThread(threadId: string): Promise<void>;
  unsettleThread(threadId: string): Promise<void>;
  /** 置顶/取消置顶线程(幂等);置顶会同时取消收纳。 */
  pinThread(threadId: string): Promise<void>;
  unpinThread(threadId: string): Promise<void>;
  /** 手动改名(此后标题不再被自动生成覆盖)。 */
  renameThread(threadId: string, title: string): Promise<void>;
  /** 用整段对话重新生成标题(已经在生成就什么都不做)。 */
  regenerateThreadTitle(threadId: string): Promise<void>;
  /** 确保"无项目"(scratch 项目)存在,并把它放进项目列表。 */
  openScratchProject(): Promise<Project>;
  /** 收到的每一条壳流条目(快照、事件、项目列表)在更新 store 之前先交给监听者;返回取消函数。 */
  subscribeItems(listener: (item: ShellStreamItem) => void): () => void;
  /** 开始订阅;返回停止函数。 */
  start(): () => void;
}

export function createShellStore(connection: Connection): ShellStore {
  const store = createStore<ShellState>(initialShellState);
  const itemListeners = new Set<(item: ShellStreamItem) => void>();

  const setProjects = (projects: ReadonlyArray<Project>) =>
    store.setState((state) => ({ ...state, shell: { ...state.shell, projects } }));

  const spec: SubscriptionSpec = {
    method: "subscribeShell",
    params: () => {
      const { sequence } = store.getState();
      return sequence > 0 ? { afterSequence: sequence } : {};
    },
    onItem: (item) => {
      for (const listener of [...itemListeners]) listener(item as ShellStreamItem);
      store.setState((state) => applyShellItem(state, item as ShellStreamItem));
    },
    onStatus: (status, error) => {
      store.setState((state) => ({
        ...state,
        synced: status === "live",
        error: status === "failed" ? (error?.message ?? "Subscription failed.") : null,
      }));
      // 项目不走事件日志:断线期间的变化靠上线后拉一次补上(在线时服务端会推 "projects")
      if (status === "live") connection.request("listProjects").then(setProjects, () => {});
    },
  };

  const remember = (project: Project) => {
    store.setState((state) => ({
      ...state,
      shell: { ...state.shell, projects: upsert(state.shell.projects, project, (p) => p.id) },
    }));
    return project;
  };

  const dispatch = async (
    type:
      | "thread.settle"
      | "thread.unsettle"
      | "thread.pin"
      | "thread.unpin"
      | "thread.regenerateTitle",
    threadId: string,
  ) => {
    await connection.request("dispatchCommand", { type, commandId: crypto.randomUUID(), threadId });
  };

  return {
    store,
    settleThread: (threadId) => dispatch("thread.settle", threadId),
    unsettleThread: (threadId) => dispatch("thread.unsettle", threadId),
    pinThread: (threadId) => dispatch("thread.pin", threadId),
    unpinThread: (threadId) => dispatch("thread.unpin", threadId),
    renameThread: async (threadId, title) => {
      await connection.request("dispatchCommand", {
        type: "thread.rename",
        commandId: crypto.randomUUID(),
        threadId,
        title,
      });
    },
    regenerateThreadTitle: (threadId) => dispatch("thread.regenerateTitle", threadId),
    addProject: async (path) => remember(await connection.request("addProject", { path })),
    updateProject: async (params) => remember(await connection.request("updateProject", params)),
    removeProject: async (projectId, discardWorktrees) => {
      await connection.request("removeProject", { projectId, discardWorktrees });
      store.setState((state) => ({
        ...state,
        shell: {
          ...state.shell,
          projects: state.shell.projects.filter((project) => project.id !== projectId),
        },
      }));
    },
    openScratchProject: async () => remember(await connection.request("openScratchProject")),
    subscribeItems: (listener) => {
      itemListeners.add(listener);
      return () => itemListeners.delete(listener);
    },
    start: () => connection.subscribe(spec),
  };
}
