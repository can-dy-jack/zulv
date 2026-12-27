import { isValidBranchName } from "@zulv/contracts";
import { RpcError } from "../errors.ts";
import { git, withRepoLock } from "./git.ts";
import { getGitStatus, invalidateGitStatus, resolveBranchRef } from "./gitStatus.ts";

const TIMEOUT_MS = 2 * 60 * 1000;

/** 工作树的根目录;读不出来(目录还不存在、不在仓库里)是 null。 */
const workingTreeOf = (cwd: string): Promise<string | null> =>
  git(["rev-parse", "--show-toplevel"], cwd).then(
    (result) => (result.code === 0 ? result.stdout.trim() : null),
    () => null,
  );

/** `others` 里有没有目录和 `cwd` 在同一个工作树(同一仓库的子目录也算):换分支会把那里的文件一起换掉。 */
export async function sharesWorkingTree(
  cwd: string,
  others: ReadonlyArray<string>,
): Promise<boolean> {
  if (others.length === 0) return false;
  const tree = await workingTreeOf(cwd);
  if (tree === null) return false;
  return (await Promise.all([...new Set(others)].map(workingTreeOf))).includes(tree);
}

/**
 * 切换分支(`switch`)或新建并切换(`switch -c`)。只做本地分支和远端分支(`origin/x`,切过去会建一个跟踪它的本地分支);
 * 合并 / 变基进行中拒绝。工作区有没提交的改动时由 git 自己判断:不冲突就带过去,冲突就拒绝并原样转述。
 */
export async function switchBranch(
  cwd: string,
  input: { readonly branch: string; readonly create: boolean; readonly from?: string | undefined },
): Promise<{ readonly branch: string }> {
  const { branch, create, from } = input;
  if (!isValidBranchName(branch)) throw new RpcError("invalid", "Invalid branch name.");
  if (from !== undefined && !isValidBranchName(from))
    throw new RpcError("invalid", "Invalid base branch.");
  return withRepoLock(cwd, async () => {
    try {
      const status = await getGitStatus(cwd);
      if (status.operation !== null)
        throw new RpcError(
          "rejected",
          `A ${status.operation} is in progress: finish or abort it first.`,
        );
      let args: string[];
      let target = branch;
      if (create) {
        if (await resolveBranchRef(cwd, branch))
          throw new RpcError("rejected", `The branch "${branch}" already exists.`);
        if (from !== undefined && (await resolveBranchRef(cwd, from)) === null)
          throw new RpcError("rejected", `The branch "${from}" was not found.`);
        args = ["switch", "--no-track", "-c", branch, ...(from === undefined ? [] : [from])];
      } else {
        const ref = await resolveBranchRef(cwd, branch);
        if (ref === null) throw new RpcError("rejected", `The branch "${branch}" was not found.`);
        if (ref.startsWith("refs/remotes/")) {
          // origin/feature → 本地的 feature,跟踪远端的;本地已经有同名分支就直接切过去
          target = branch.slice(branch.indexOf("/") + 1);
          args =
            (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${target}`], cwd)).code ===
            0
              ? ["switch", target]
              : ["switch", "--track", branch];
        } else args = ["switch", branch];
      }
      const result = await git(args, cwd, { timeoutMs: TIMEOUT_MS });
      if (result.code !== 0)
        throw new RpcError(
          "rejected",
          (result.stderr.trim() || result.stdout.trim()).slice(-1500) || "git switch failed.",
        );
      return { branch: target };
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}

export interface DeleteBranchResult {
  readonly deleted: boolean;
  /** 还有没合并的提交,没删(`force` 才会删)。 */
  readonly notMerged: boolean;
  /** 删掉的分支原来指向的提交,删错了可以 `git branch <名字> <提交>` 找回。 */
  readonly was: string | null;
}

/**
 * 删一个本地分支:默认 `branch -d`(没合并的提交会被拒绝,返回 `notMerged`,调用方确认后带 `force` 再来 → `-D`)。
 * 当前分支、别的 worktree 检出着的分支(git 自己会拒绝)、`protectedBranches`(线程自己的 worktree 分支)都不删。
 */
export async function deleteBranch(
  cwd: string,
  input: {
    readonly branch: string;
    readonly force: boolean;
    readonly protectedBranches: ReadonlySet<string>;
  },
): Promise<DeleteBranchResult> {
  const { branch, force } = input;
  if (!isValidBranchName(branch)) throw new RpcError("invalid", "Invalid branch name.");
  return withRepoLock(cwd, async () => {
    try {
      const tip = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd);
      if (tip.code !== 0) throw new RpcError("rejected", `The branch "${branch}" was not found.`);
      const current = await git(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
      if (current.stdout.trim() === branch)
        throw new RpcError("rejected", "The current branch cannot be deleted: switch away first.");
      if (input.protectedBranches.has(branch))
        throw new RpcError(
          "rejected",
          "This branch belongs to a thread's worktree: delete the thread instead.",
        );
      const was = tip.stdout.trim();
      const result = await git(["branch", force ? "-D" : "-d", "--", branch], cwd);
      if (result.code === 0) return { deleted: true, notMerged: false, was };
      const text = (result.stderr.trim() || result.stdout.trim()).slice(-1000);
      if (!force && /not fully merged/i.test(text)) return { deleted: false, notMerged: true, was };
      throw new RpcError("rejected", text || "git branch failed.");
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}
