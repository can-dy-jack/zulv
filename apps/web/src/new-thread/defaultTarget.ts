import {
  isScratchProject,
  SCRATCH_PROJECT_ID,
  type Project,
  type ShellThread,
} from "@zulv/contracts";
import { partitionSidebarThreads } from "../sidebar/sidebarThreads.ts";

const LAST_PROJECT_KEY = "zulv.newthread.project";

export interface NewThreadTarget {
  readonly projectId: string;
  readonly worktree: boolean;
}

/** 新线程在这个项目里的默认工作区模式:Git 项目按它的设置,其余是本地。和新建对话框的 ↵ 一致。 */
export const defaultWorktreeFor = (project: Project | undefined): boolean =>
  project !== undefined && project.isGit && project.defaultThreadMode === "worktree";

/** 记下用户最近一次为新线程选的项目(发出第一条消息、或在新线程页/新建对话框里换项目)。 */
export function rememberNewThreadProject(projectId: string): void {
  localStorage.setItem(LAST_PROJECT_KEY, projectId);
}

export const readNewThreadProject = (): string | null => localStorage.getItem(LAST_PROJECT_KEY);

/**
 * 打开应用时默认的新线程:上次选的项目;没有(或已被移除)就用最近有活动的线程所在的项目,
 * 再退到第一个项目,都没有就是"无项目"。"无项目"由服务端托管,第一次用之前不在列表里,所以它总是有效。
 */
export function pickDefaultTarget(
  projects: ReadonlyArray<Project>,
  threads: ReadonlyArray<ShellThread>,
  rememberedId: string | null,
): NewThreadTarget {
  const real = projects.filter((project) => !isScratchProject(project));
  const scratch: NewThreadTarget = { projectId: SCRATCH_PROJECT_ID, worktree: false };
  const resolve = (id: string | null | undefined): NewThreadTarget | undefined => {
    if (id === null || id === undefined) return undefined;
    if (id === SCRATCH_PROJECT_ID) return scratch;
    const project = real.find((candidate) => candidate.id === id);
    return project === undefined
      ? undefined
      : { projectId: project.id, worktree: defaultWorktreeFor(project) };
  };
  return (
    resolve(rememberedId) ??
    resolve(partitionSidebarThreads(threads).active[0]?.thread.projectId) ??
    resolve(real[0]?.id) ??
    scratch
  );
}
