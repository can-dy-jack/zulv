import { isScratchProject, type Project, type ShellThread } from "@zulv/contracts";
import { useEffect, useState } from "react";

const SCOPE_KEY = "zulv.sidebar.project-scope";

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
