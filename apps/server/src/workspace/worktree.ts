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
 * worktree 从项目 HEAD 切出时的起点,存在仓库的隐藏 ref 里(和检查点 ref 同一约定),
 * 整分支 diff 拿它当对比基准。删除线程时随分支一起清掉。
 */
export const worktreeBaseRef = (threadId: string) => `refs/ade/worktree-base/${threadId}`;

async function refExists(repo: string, refName: string): Promise<boolean> {
  return git(["show-ref", "--verify", "--quiet", refName], repo)
    .then(() => true)
    .catch(() => false);
}

// 同一路径的并发创建共用一次操作:agent 的 provider-turn.start 和终端的 openTerminal 会
// 同时触发;没有互斥的话,检出中途 .git 已经存在,后到的调用会以为已经建好。
const inFlight = new Map<string, Promise<{ created: boolean }>>();

/**
 * 确保线程的 worktree 存在;已经存在就什么也不做。第一次运行时才创建(惰性),
 * 所以 thread.create 保持纯粹,重复创建、重启后重建都是幂等的。
 * 新分支从项目当前的 HEAD 切出(起点记在 worktreeBaseRef);分支已存在(worktree 被删过)就直接用它。
 * 注意:worktree 里只有已提交的文件,被 .gitignore 的东西(node_modules、.env 等)不会带过去。
 * 返回 created 表示这次是第一次创建(调用方可以据此跑创建后脚本)。
 */
export function ensureWorktree(
  repo: string,
  threadId: string,
  worktree: ThreadWorktree,
): Promise<{ created: boolean }> {
  const existing = inFlight.get(worktree.path);
  if (existing !== undefined) return existing;
  const task = createWorktree(repo, threadId, worktree).finally(() =>
    inFlight.delete(worktree.path),
  );
  inFlight.set(worktree.path, task);
  return task;
}

async function createWorktree(
  repo: string,
  threadId: string,
  worktree: ThreadWorktree,
): Promise<{ created: boolean }> {
  if (existsSync(join(worktree.path, ".git"))) return { created: false };
  await mkdir(dirname(worktree.path), { recursive: true });
  // 目录被手动删掉但 git 里还登记着:先清掉登记,否则 add 会报"已登记"
  await git(["worktree", "prune"], repo);
  // 显式判断分支是否存在,而不是解析 git 的报错文案(文案随系统语言变化)
  if (await refExists(repo, `refs/heads/${worktree.branch}`)) {
    await git(["worktree", "add", worktree.path, worktree.branch], repo);
    return { created: false };
  }
  await git(["worktree", "add", "-b", worktree.branch, worktree.path, "HEAD"], repo);
  await git(["update-ref", worktreeBaseRef(threadId), "HEAD"], repo);
  return { created: true };
}

export interface WorktreeInfo {
  readonly exists: boolean;
  readonly changedFiles: number;
  readonly commitsAhead: number;
}

/**
 * 丢弃 worktree 之前给用户看的信息:有多少未提交的文件、丢弃分支会丢掉多少提交。
 * commitsAhead 比的是所有其他分支和远端(不含这个分支自己),与项目当前在哪个分支无关。
 */
export async function worktreeInfo(repo: string, worktree: ThreadWorktree): Promise<WorktreeInfo> {
  const exists = existsSync(join(worktree.path, ".git"));
  const changedFiles = exists
    ? (await git(["status", "--porcelain"], worktree.path)).split("\n").filter((l) => l !== "")
        .length
    : 0;
  const commitsAhead = await git(
    [
      "rev-list",
      "--count",
      worktree.branch,
      "--not",
      `--exclude=${worktree.branch}`,
      "--branches",
      "--remotes",
    ],
    repo,
  )
    .then((out) => Number(out.trim()) || 0)
    .catch(() => 0); // 分支已经不存在
  return { exists, changedFiles, commitsAhead };
}

/**
 * 删除线程的 worktree 目录、分支和 base ref(未合并的改动会丢失,调用方要先让用户确认)。
 * 幂等:目录或分支已经不在了就跳过。只处理 `root` 之内的目录,即使库里的路径被改坏也不会删到别处。
 */
export async function removeWorktree(
  repo: string,
  threadId: string,
  worktree: ThreadWorktree,
  root: string,
): Promise<void> {
  const target = resolve(worktree.path);
  if (!target.startsWith(resolve(root) + sep))
    throw new Error(`Refusing to remove a worktree outside ${root}: ${worktree.path}`);
  if (existsSync(target)) await git(["worktree", "remove", "--force", target], repo);
  await git(["worktree", "prune"], repo);
  if (await refExists(repo, `refs/heads/${worktree.branch}`))
    await git(["branch", "-D", worktree.branch], repo);
  await git(["update-ref", "-d", worktreeBaseRef(threadId)], repo).catch(() => {});
}
