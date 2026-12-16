import { isValidBranchName } from "@zulv/contracts";
import { RpcError } from "../errors.ts";
import { git, withRepoLock } from "./git.ts";
import { getGitStatus, invalidateGitStatus, resolveBranchRef } from "./gitStatus.ts";

const TIMEOUT_MS = 2 * 60 * 1000;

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
