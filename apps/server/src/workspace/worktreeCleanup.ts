import {
  defaultWorktreeBranch,
  isValidBranchName,
  type ManagedWorktree,
  type Project,
  type Thread,
  type ThreadWorktree,
} from "@zulv/contracts";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { Db } from "../persistence/db.ts";
import { listProjects } from "./projects.ts";
import { removeWorktree, worktreeBranch, worktreeInfo } from "./worktree.ts";

/** 线程还在用的 worktree 路径集合(线程删掉后保留的才算"可清理")。 */
export function worktreePathsInUse(db: Db): Set<string> {
  return new Set(worktreeUsers(db).map((user) => user.worktree.path));
}

/** 所有带 worktree 的线程(id 和它的 worktree)。 */
function worktreeUsers(db: Db): { id: string; worktree: ThreadWorktree }[] {
  const rows = db.prepare("SELECT payload_json FROM projection_threads").all() as {
    payload_json: string;
  }[];
  const users: { id: string; worktree: ThreadWorktree }[] = [];
  for (const row of rows) {
    const thread = JSON.parse(row.payload_json) as Thread;
    if (thread.worktree !== undefined) users.push({ id: thread.id, worktree: thread.worktree });
  }
  return users;
}

/** 除了 `exceptThreadId` 之外,还有哪些线程在用这个 worktree 目录(几个线程可以共用一个)。 */
export function otherWorktreeUsers(db: Db, path: string, exceptThreadId?: string): string[] {
  const target = resolve(path);
  return worktreeUsers(db)
    .filter((user) => user.id !== exceptThreadId && resolve(user.worktree.path) === target)
    .map((user) => user.id);
}

/**
 * 新线程要接着用的已有 worktree:必须是这个项目在 `root` 下管理的、目录还在的 worktree。
 * 分支以目录里实际检出的为准(不信任调用方);合并目标沿用别的线程记下的,没有(保留下来的)就用调用方给的。
 */
export async function resolveReusableWorktree(
  db: Db,
  root: string,
  projectId: string,
  path: string,
  baseBranch: string | undefined,
): Promise<ThreadWorktree> {
  const target = resolve(path);
  if (dirname(target) !== join(resolve(root), projectId.slice(0, 8)))
    throw new Error("This worktree does not belong to the project.");
  if (!existsSync(join(target, ".git"))) throw new Error("This worktree no longer exists.");
  const branch = await worktreeBranch(target);
  if (branch === null || !isValidBranchName(branch))
    throw new Error("This worktree is not on a branch.");
  const inherited = worktreeUsers(db).find(
    (user) => resolve(user.worktree.path) === target && user.worktree.baseBranch !== undefined,
  )?.worktree.baseBranch;
  const base = inherited ?? baseBranch;
  return { path: target, branch, ...(base === undefined ? {} : { baseBranch: base }) };
}

/** worktree 目录的布局是 <root>/<projectId 前 8 位>/<threadId>;按这个约定反查项目。 */
function projectForDir(db: Db, dir: string) {
  return listProjects(db).find((p) => p.isGit && p.id.startsWith(dir));
}

/**
 * 列出 root 之下管理的所有 worktree,带上未提交改动和领先提交数(清理时给用户看的代价)。
 * 项目已删除的目录跳过:拿不到仓库就删不掉分支,先不管。
 */
export async function listManagedWorktrees(db: Db, root: string): Promise<ManagedWorktree[]> {
  const inUse = worktreePathsInUse(db);
  const out: ManagedWorktree[] = [];
  let groups: string[];
  try {
    groups = readdirSync(root);
  } catch {
    return out; // root 还不存在:从来没有创建过 worktree
  }
  for (const group of groups) {
    const project = projectForDir(db, group);
    if (project === undefined) continue;
    const dir = join(root, group);
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const threadId of entries) {
      const path = join(dir, threadId);
      if (!existsSync(join(path, ".git"))) continue;
      const branch = (await worktreeBranch(path)) ?? defaultWorktreeBranch(threadId);
      const info = await worktreeInfo(project.rootPath, { path, branch }).catch(() => ({
        exists: true,
        changedFiles: 0,
        commitsAhead: 0,
      }));
      out.push({
        path,
        threadId,
        projectId: project.id,
        projectName: project.name,
        branch,
        inUse: inUse.has(path),
        changedFiles: info.changedFiles,
        commitsAhead: info.commitsAhead,
      });
    }
  }
  return out;
}

/**
 * 删除一个保留的 worktree(目录、分支、base ref)。拒绝删除线程还在用的——
 * 那种要走删线程的流程(先确认、再清会话和检查点)。
 */
export async function removeManagedWorktree(db: Db, root: string, path: string): Promise<void> {
  const target = resolve(path);
  if (!target.startsWith(resolve(root) + sep))
    throw new Error(`Refusing to remove a worktree outside ${root}: ${path}`);
  const threadId = basename(target);
  const project = projectForDir(db, basename(dirname(target)));
  if (project === undefined) throw new Error("Unknown project for this worktree.");
  if (worktreePathsInUse(db).has(target))
    throw new Error("This worktree is still in use; delete the thread instead.");
  await removeWorktree(
    project.rootPath,
    threadId,
    { path: target, branch: (await worktreeBranch(target)) ?? defaultWorktreeBranch(threadId) },
    root,
    { teardown: project.worktreeTeardown },
  );
}

/**
 * 移除项目时一并删掉它保留下来的 worktree(线程早就删了、只剩目录和分支的)。
 * `skip` 里的线程刚被删掉,它们的 worktree 由删线程的善后去删,这里不碰,免得两边同时操作一个仓库。
 * 删不掉的跳过(返回失败的路径),不挡住移除。
 */
export async function removeKeptWorktrees(
  db: Db,
  root: string,
  project: Project,
  skip: ReadonlySet<string>,
): Promise<string[]> {
  const dir = join(root, project.id.slice(0, 8));
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const inUse = worktreePathsInUse(db);
  const failed: string[] = [];
  for (const threadId of entries) {
    const path = join(dir, threadId);
    if (skip.has(threadId) || inUse.has(path) || !existsSync(join(path, ".git"))) continue;
    await removeWorktree(
      project.rootPath,
      threadId,
      { path, branch: (await worktreeBranch(path)) ?? defaultWorktreeBranch(threadId) },
      root,
      { teardown: project.worktreeTeardown },
    ).catch(() => failed.push(path));
  }
  return failed;
}
