import type { GitOperation } from "@zulv/contracts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { RpcError } from "../errors.ts";
import { git, gitOk, withRepoLock } from "./git.ts";
import { safeRelativePath } from "./gitOps.ts";
import { getGitStatus, invalidateGitStatus } from "./gitStatus.ts";

const TIMEOUT_MS = 5 * 60 * 1000;
const NO_EDITOR = { GIT_EDITOR: "true" };
const MARKER = /^(<{7}|={7}|>{7})( |$)/m;

export type ConflictSide = "ours" | "theirs" | "mark";
export type OperationAction = "continue" | "abort" | "skip";

const unmerged = async (cwd: string): Promise<string[]> =>
  (await gitOk(["diff", "--name-only", "--diff-filter=U", "-z"], cwd))
    .split("\0")
    .filter((file) => file !== "");

/**
 * 解决一个冲突文件:`ours` / `theirs` 取某一边的整个文件(合并时 ours 是当前分支、theirs 是传入的;
 * 变基时反过来:ours 是被变基到的那一边、theirs 是自己的提交),`mark` 是用户已经手工改好了,标记为已解决。
 * 都会 `git add`。手工改的文件里还留着冲突标记时拒绝标记。
 */
export async function resolveConflict(
  cwd: string,
  input: { readonly path: string; readonly side: ConflictSide },
): Promise<void> {
  const path = safeRelativePath(input.path);
  await withRepoLock(cwd, async () => {
    try {
      if (!(await unmerged(cwd)).includes(path))
        throw new RpcError("not_found", `${path} has no conflict to resolve.`);
      if (input.side === "mark") {
        const text = await readFile(join(cwd, path), "utf8").catch(() => "");
        if (MARKER.test(text))
          throw new RpcError("rejected", `${path} still contains conflict markers.`);
      } else {
        const checkout = await git(
          ["--literal-pathspecs", "checkout", `--${input.side}`, "--", path],
          cwd,
        );
        if (checkout.code !== 0)
          throw new RpcError(
            "rejected",
            `Cannot take ${input.side} for ${path} (one side may have deleted it): resolve it by hand.`,
          );
      }
      await gitOk(["--literal-pathspecs", "add", "--", path], cwd);
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}

const COMMANDS: Record<GitOperation, string> = {
  merge: "merge",
  rebase: "rebase",
  "cherry-pick": "cherry-pick",
  revert: "revert",
};

/**
 * 对进行中的合并 / 变基 / 拣选 / 回滚:继续(冲突都解决了才行;变基、拣选可能又停在下一个提交的冲突上,
 * 这时返回 `done: false`)、中止、跳过(合并没有)。返回操作是不是已经结束。
 */
export async function runOperation(
  cwd: string,
  action: OperationAction,
): Promise<{ readonly done: boolean }> {
  return withRepoLock(cwd, async () => {
    try {
      const operation = (await getGitStatus(cwd)).operation;
      if (operation === null) throw new RpcError("rejected", "There is nothing in progress.");
      if (action === "skip" && operation === "merge")
        throw new RpcError("invalid", "A merge cannot be skipped: abort it instead.");
      const left = await unmerged(cwd);
      if (action === "continue" && left.length > 0)
        throw new RpcError(
          "rejected",
          `Resolve the conflicts first: ${left.slice(0, 20).join(", ")}.`,
        );
      const command = COMMANDS[operation];
      // 合并没有 `merge --continue` 的老写法兼容问题,但 `git commit --no-edit` 在所有版本都行
      const args =
        operation === "merge" && action === "continue"
          ? ["commit", "--no-edit"]
          : [command, `--${action}`];
      const result = await git(args, cwd, { env: NO_EDITOR, timeoutMs: TIMEOUT_MS });
      const after = (await getGitStatus(cwd)).operation;
      if (result.code !== 0) {
        // 变基 / 拣选继续之后又在下一个提交上冲突:还在进行中,不算失败
        if (after === operation && (await unmerged(cwd)).length > 0) return { done: false };
        throw new RpcError("rejected", (result.stderr.trim() || result.stdout.trim()).slice(-1500));
      }
      return { done: after === null };
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}
