import type { ThreadWorktree } from "@zulv/contracts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

function git(args: ReadonlyArray<string>, cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd }, (error, _stdout, stderr) => {
      if (error === null) return resolve();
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
