import type { ThreadWorktree } from "@zulv/contracts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

function git(args: ReadonlyArray<string>, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd }, (error, stdout, stderr) => {
      if (error === null) return resolve(stdout);
      reject(new Error(stderr.trim() || error.message));
    });
  });
}

/**
 * 确保线程的 worktree 存在;已经存在就什么也不做。第一次运行时才创建(惰性),
 * 所以 thread.create 保持纯粹,重复创建、重启后重建都是幂等的。
 * 新分支从项目当前的 HEAD 切出;分支已存在(worktree 被删过)就直接用它。
 * 注意:worktree 里只有已提交的文件,被 .gitignore 的东西(node_modules、.env 等)不会带过去。
 */
export async function ensureWorktree(repo: string, worktree: ThreadWorktree): Promise<void> {
  if (existsSync(join(worktree.path, ".git"))) return;
  await mkdir(dirname(worktree.path), { recursive: true });
  // 目录被手动删掉但 git 里还登记着:先清掉登记,否则 add 会报"已登记"
  await git(["worktree", "prune"], repo);
  try {
    await git(["worktree", "add", "-b", worktree.branch, worktree.path, "HEAD"], repo);
  } catch (error) {
    if (!/already exists/.test(error instanceof Error ? error.message : "")) throw error;
    await git(["worktree", "add", worktree.path, worktree.branch], repo);
  }
}

export interface WorktreeInfo {
  readonly exists: boolean;
  readonly changedFiles: number;
  readonly commitsAhead: number;
}

/** 丢弃 worktree 之前给用户看的信息:有多少未提交的文件、分支上有多少项目 HEAD 里没有的提交。 */
export async function worktreeInfo(repo: string, worktree: ThreadWorktree): Promise<WorktreeInfo> {
  const exists = existsSync(join(worktree.path, ".git"));
  const changedFiles = exists
    ? (await git(["status", "--porcelain"], worktree.path)).split("\n").filter((l) => l !== "")
        .length
    : 0;
  const commitsAhead = await git(["rev-list", "--count", worktree.branch, "--not", "HEAD"], repo)
    .then((out) => Number(out.trim()) || 0)
    .catch(() => 0); // 分支已经不存在
  return { exists, changedFiles, commitsAhead };
}

/**
 * 删除线程的 worktree 目录和分支(未合并的改动会丢失,调用方要先让用户确认)。幂等:
 * 目录或分支已经不在了就跳过。只处理 `root` 之内的目录,即使库里的路径被改坏也不会删到别处。
 */
export async function removeWorktree(
  repo: string,
  worktree: ThreadWorktree,
  root: string,
): Promise<void> {
  const target = resolve(worktree.path);
  if (!target.startsWith(resolve(root) + sep))
    throw new Error(`Refusing to remove a worktree outside ${root}: ${worktree.path}`);
  if (existsSync(target)) await git(["worktree", "remove", "--force", target], repo);
  await git(["worktree", "prune"], repo);
  await git(["branch", "-D", worktree.branch], repo).catch((error: unknown) => {
    if (!/not found/i.test(error instanceof Error ? error.message : "")) throw error;
  });
}
