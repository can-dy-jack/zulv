import {
  isActiveRunStatus,
  isScratchProject,
  threadActivityAt,
  type AgentInfo,
  type AgentList,
  type Project,
  type ShellThread,
} from "@zulv/contracts";
import { useEffect, useState } from "react";

const SCOPE_KEY = "zulv.sidebar.project-scope";
const SETTLED_OPEN_KEY = "zulv.sidebar.settled-open";

/** 每分钟刷新一次的当前时间,让侧栏里的相对时间("5分钟")自己走。页面隐藏时不触发重渲染。 */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** 项目的显示名:"无项目"(scratch 项目)按界面语言显示,其他用目录名。 */
export const projectLabel = (project: Project, noProjectLabel: string): string =>
  isScratchProject(project) ? noProjectLabel : project.name;

/** 筛选的项目已经不在了(被删、还没同步到)就当作"全部项目";存的值保留,项目回来筛选也回来。 */
export const resolveScope = (
  scopeProjectId: string | null,
  projects: ReadonlyArray<Project>,
): Project | null => projects.find((project) => project.id === scopeProjectId) ?? null;

/** 侧栏的线程列表:先按项目筛选,再按搜索词匹配标题、worktree 分支和项目名(不区分大小写)。顺序保持服务端的(最近更新在前)。 */
export function filterSidebarThreads(
  threads: ReadonlyArray<ShellThread>,
  options: {
    readonly query: string;
    readonly scope: Project | null;
    readonly labelOf: (projectId: string) => string;
  },
): ShellThread[] {
  const query = options.query.trim().toLowerCase();
  return threads.filter(({ thread }) => {
    if (options.scope !== null && thread.projectId !== options.scope.id) return false;
    if (query === "") return true;
    return [thread.title, thread.worktree?.branch ?? "", options.labelOf(thread.projectId)].some(
      (text) => text.toLowerCase().includes(query),
    );
  });
}

/**
 * 线程在侧栏显示的 Provider 图标:真正跑过回合的 agent(最早的在前、最近用的在后);
 * 还没跑过回合(或旧 run 没记 agent)时退回线程当前选的 agent。列表里已找不到的跳过。
 */
export function agentsOfThread(list: AgentList | null, item: ShellThread): AgentInfo[] {
  if (list === null) return [];
  const used = (item.usedAgentIds ?? []).flatMap((id) => {
    const agent = list.agents.find((candidate) => candidate.id === id);
    return agent === undefined ? [] : [agent];
  });
  if (used.length > 0) return used;
  const current = list.agents.find(
    (candidate) => candidate.id === (item.thread.agentId ?? list.defaultAgentId),
  );
  return current === undefined ? [] : [current];
}

/** 侧栏里这条线程的活动时刻(相对时间和排序都用它;`thread.updatedAt` 只在创建时写一次)。 */
export const sidebarActivityAt = ({ thread, latestRun }: ShellThread): string =>
  threadActivityAt(thread, latestRun);

/** 能不能收纳:正在跑的不行(服务端对排队中的 run 也会拒绝)。 */
export const canSettle = ({ latestRun }: ShellThread): boolean =>
  latestRun === null || !isActiveRunStatus(latestRun.status);

const byKeyDesc = (key: (item: ShellThread) => string) => (a: ShellThread, b: ShellThread) => {
  const [left, right] = [key(a), key(b)];
  return left === right ? (a.thread.id < b.thread.id ? -1 : 1) : left < right ? 1 : -1;
};

/**
 * 分成"直接展示"和"已收纳"两组:前者置顶的在最上面(后置顶的在前),其余按最近活动倒序;
 * 后者按收纳时刻倒序。服务端保证收纳的线程不再置顶,万一两者都有,按收纳算。
 */
export function partitionSidebarThreads(threads: ReadonlyArray<ShellThread>): {
  readonly active: ShellThread[];
  readonly settled: ShellThread[];
} {
  const settled = threads.filter(({ thread }) => thread.settledAt !== undefined);
  const active = threads.filter(({ thread }) => thread.settledAt === undefined);
  const pinned = active.filter(({ thread }) => thread.pinnedAt !== undefined);
  const rest = active.filter(({ thread }) => thread.pinnedAt === undefined);
  return {
    active: [
      ...pinned.sort(byKeyDesc(({ thread }) => thread.pinnedAt ?? "")),
      ...rest.sort(byKeyDesc(sidebarActivityAt)),
    ],
    settled: settled.sort(byKeyDesc(({ thread }) => thread.settledAt ?? "")),
  };
}

/** 复制出来的对话的标题:原标题后面加上"副本"的标记,超长时截掉原标题的尾巴。 */
export function duplicateTitle(title: string, suffix: string, maxChars: number): string {
  // 按字素数,和服务端的 clipGraphemes 一致
  const graphemes = (text: string) =>
    Array.from(new Intl.Segmenter().segment(text), (part) => part.segment);
  const room = Math.max(0, maxChars - graphemes(suffix).length);
  const head = graphemes(title).slice(0, room).join("").trimEnd();
  return `${head}${suffix}`;
}

/** "已收纳"区是否展开,记在 localStorage 里(默认收起)。 */
export function useSettledOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => localStorage.getItem(SETTLED_OPEN_KEY) === "1");
  const update = (next: boolean) => {
    localStorage.setItem(SETTLED_OPEN_KEY, next ? "1" : "0");
    setOpen(next);
  };
  return [open, update];
}

/** 侧栏筛选的项目 id(null = 全部项目),记在 localStorage 里。 */
export function useProjectScope(): [string | null, (projectId: string | null) => void] {
  const [scope, setScope] = useState<string | null>(() => localStorage.getItem(SCOPE_KEY));
  const update = (projectId: string | null) => {
    if (projectId === null) localStorage.removeItem(SCOPE_KEY);
    else localStorage.setItem(SCOPE_KEY, projectId);
    setScope(projectId);
  };
  return [scope, update];
}
