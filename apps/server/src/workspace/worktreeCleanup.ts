import {
  defaultWorktreeBranch,
  isValidBranchName,
  type ManagedWorktree,
  type Project,
  type Thread,
  type ThreadWorktree,
} from "@zulv/contracts";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Db } from "../persistence/db.ts";
import { getServerSettings } from "../persistence/settings.ts";
import { git as runGit } from "./git.ts";
import { listProjects } from "./projects.ts";
import { removeWorktree, worktreeBranch, worktreeInfo } from "./worktree.ts";

const execFileAsync = promisify(execFile);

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

interface Found {
  readonly path: string;
  readonly threadId: string;
  readonly project: Project;
}

/** root 之下管理的所有 worktree 目录(不读 git,很快)。项目已删除的目录跳过:拿不到仓库就删不掉分支,先不管。 */
function enumerateWorktrees(db: Db, root: string): Found[] {
  const out: Found[] = [];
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
      if (existsSync(join(path, ".git"))) out.push({ path, threadId, project });
    }
  }
  return out;
}

/** 分支最后一次提交和目录修改时间里较晚的那个。 */
async function lastActivity(found: Found, branch: string): Promise<number> {
  let latest = 0;
  try {
    latest = statSync(found.path).mtimeMs;
  } catch {}
  const committed = await runGit(["log", "-1", "--format=%ct", branch], found.project.rootPath)
    .then((result) => (result.code === 0 ? Number(result.stdout.trim()) * 1000 : 0))
    .catch(() => 0);
  return Math.max(latest, Number.isFinite(committed) ? committed : 0);
}

/**
 * 列出 root 之下管理的所有 worktree,带上未提交改动和领先提交数(清理时给用户看的代价)。
 * `known` 为 false 表示 git 读不出这个目录的状态:界面上按"没有改动"显示,但自动清理不能当它是干净的。
 */
async function collectWorktrees(
  db: Db,
  root: string,
): Promise<ReadonlyArray<{ readonly item: ManagedWorktree; readonly known: boolean }>> {
  const inUse = worktreePathsInUse(db);
  const out: { item: ManagedWorktree; known: boolean }[] = [];
  for (const found of enumerateWorktrees(db, root)) {
    const { path, threadId, project } = found;
    const branch = (await worktreeBranch(path)) ?? defaultWorktreeBranch(threadId);
    const info = await worktreeInfo(project.rootPath, { path, branch }).catch(() => null);
    out.push({
      known: info !== null,
      item: {
        path,
        threadId,
        projectId: project.id,
        projectName: project.name,
        branch,
        inUse: inUse.has(path),
        changedFiles: info?.changedFiles ?? 0,
        commitsAhead: info?.commitsAhead ?? 0,
        lastActivityAt: new Date(await lastActivity(found, branch)).toISOString(),
      },
    });
  }
  return out;
}

export async function listManagedWorktrees(db: Db, root: string): Promise<ManagedWorktree[]> {
  return (await collectWorktrees(db, root)).map(({ item }) => item);
}

const USAGE_TIMEOUT_MS = 60_000;

/**
 * 目录里文件大小的总和(不跟符号链接和 Windows 的目录联接,pnpm 的 node_modules 全是联接);
 * 超过 `timeoutMs` 还没数完就放弃,返回 null。Windows 没有 `du`,用它。
 */
export async function directoryBytes(
  path: string,
  timeoutMs = USAGE_TIMEOUT_MS,
): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  let total = 0;
  const pending = [path];
  while (pending.length > 0) {
    if (Date.now() > deadline) return null;
    const dir = pending.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const sizes = await Promise.all(
      entries.map(async (entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          pending.push(full);
          return 0;
        }
        if (!entry.isFile()) return 0;
        return lstat(full).then(
          (info) => info.size,
          () => 0,
        );
      }),
    );
    for (const size of sizes) total += size;
  }
  return total;
}

/** 一个目录(或文件)占的磁盘(字节):macOS / Linux 问 `du`,Windows 自己数;读不出来(超时、没有这个命令)就是 null。 */
export async function diskUsage(path: string): Promise<number | null> {
  if (process.platform === "win32") return directoryBytes(path);
  const kilobytes = await execFileAsync("du", ["-sk", path], {
    timeout: USAGE_TIMEOUT_MS,
    windowsHide: true,
  }).then(
    ({ stdout }) => Number.parseInt(stdout, 10),
    () => Number.NaN,
  );
  return Number.isFinite(kilobytes) ? kilobytes * 1024 : null;
}

/** 每个 worktree 目录占的磁盘(字节);读不出来就是 null。 */
export async function worktreeUsage(
  db: Db,
  root: string,
): Promise<{ path: string; bytes: number | null }[]> {
  const out: { path: string; bytes: number | null }[] = [];
  for (const { path } of enumerateWorktrees(db, root))
    out.push({ path, bytes: await diskUsage(path) });
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 清理保留下来的 worktree(线程早就删了的)。只删放心的:没有线程在用、没有未提交改动、
 * 分支上没有别处没有的提交(读不出状态的不算);`inactiveDays` 之内动过的也留着。
 * 有改动或未合并提交的一个都不动。删不掉的留着,计入 kept。
 */
export async function cleanupKeptWorktrees(
  db: Db,
  root: string,
  options: { readonly inactiveDays: number; readonly nowMs?: number },
): Promise<{
  removed: { path: string; branch: string; projectName: string }[];
  kept: number;
}> {
  const cutoff = (options.nowMs ?? Date.now()) - options.inactiveDays * DAY_MS;
  const removed: { path: string; branch: string; projectName: string }[] = [];
  let kept = 0;
  for (const { item, known } of await collectWorktrees(db, root)) {
    if (item.inUse) continue;
    const safe =
      known &&
      item.changedFiles === 0 &&
      item.commitsAhead === 0 &&
      Date.parse(item.lastActivityAt) <= cutoff;
    if (!safe) {
      kept += 1;
      continue;
    }
    try {
      await removeManagedWorktree(db, root, item.path);
      removed.push({ path: item.path, branch: item.branch, projectName: item.projectName });
    } catch {
      kept += 1;
    }
  }
  return { removed, kept };
}

/** 按设置里的天数定期清理保留的 worktree;关闭(0 天)时什么也不做。启动时先跑一次。 */
export function startWorktreeCleanup(
  db: Db,
  root: string,
  intervalMs = 60 * 60 * 1000,
): () => void {
  let running = false;
  const run = async () => {
    const days = getServerSettings(db).worktreeCleanupDays;
    if (days === 0 || running) return;
    running = true;
    try {
      const { removed } = await cleanupKeptWorktrees(db, root, { inactiveDays: days });
      if (removed.length > 0) console.info(`[server] removed ${removed.length} unused worktree(s)`);
    } catch (error) {
      console.error("[server] worktree cleanup failed:", error);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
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
