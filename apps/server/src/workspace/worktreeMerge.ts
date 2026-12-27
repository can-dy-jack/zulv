import type { BranchList, MergeStrategy } from "@zulv/contracts";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { RpcError } from "../errors.ts";
import { git, gitOk, withRepoLock, type GitResult } from "./git.ts";
import { getGitStatus, invalidateGitStatus, resolveBranchRef } from "./gitStatus.ts";

const MERGE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_BRANCHES = 500;
const NO_EDITOR = { GIT_EDITOR: "true" };

/** 项目里能选作基准的分支:本地的在前(当前分支排第一),远端的在后(`origin/HEAD` 这类别名不算)。 */
export async function listBranches(repo: string): Promise<BranchList> {
  const [local, remote, head] = await Promise.all([
    gitOk(
      ["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"],
      repo,
    ),
    gitOk(
      ["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/remotes"],
      repo,
    ),
    git(["symbolic-ref", "--quiet", "--short", "HEAD"], repo),
  ]);
  const current = head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim() : null;
  const lines = (text: string) => text.split("\n").filter((line) => line !== "");
  const locals = lines(local);
  if (current !== null && locals.includes(current))
    locals.unshift(...locals.splice(locals.indexOf(current), 1));
  const branches = [
    ...locals.map((name) => ({ name, kind: "local" as const })),
    ...lines(remote)
      .filter((name) => !name.endsWith("/HEAD") && name.includes("/"))
      .map((name) => ({ name, kind: "remote" as const })),
  ].slice(0, MAX_BRANCHES);
  return { current, branches };
}

const isClean = async (cwd: string, untracked: boolean): Promise<boolean> =>
  (
    await gitOk(
      [
        "--no-optional-locks",
        "status",
        "--porcelain",
        ...(untracked ? [] : ["--untracked-files=no"]),
      ],
      cwd,
    )
  ).trim() === "";

async function conflictedFiles(cwd: string): Promise<string[]> {
  const out = await git(["diff", "--name-only", "--diff-filter=U"], cwd);
  return out.stdout.split("\n").filter((line) => line !== "");
}

const failure = (result: GitResult) =>
  (result.stderr.trim() || result.stdout.trim()).slice(-1500) || "git failed.";

/**
 * 把基准分支合进 worktree 的分支(在 worktree 里做,不碰别处)。工作区有没提交的改动时拒绝;
 * 有冲突就停在合并中的状态,让 agent 或用户在 worktree 里解决后提交,返回 `conflicts: true`。
 */
export async function updateFromBase(
  worktree: string,
  baseBranch: string,
): Promise<{ readonly conflicts: boolean; readonly upToDate: boolean }> {
  return withRepoLock(worktree, async () => {
    try {
      const ref = await resolveBranchRef(worktree, baseBranch);
      if (ref === null)
        throw new RpcError("rejected", `The base branch "${baseBranch}" was not found.`);
      if (!(await isClean(worktree, true)))
        throw new RpcError("rejected", "Commit or discard the changes in the worktree first.");
      // 传分支名而不是完整 ref:合并提交的默认说明才是 "Merge branch 'main' into …"
      const result = await git(["merge", "--no-edit", baseBranch], worktree, {
        env: NO_EDITOR,
        timeoutMs: MERGE_TIMEOUT_MS,
      });
      if (result.code === 0)
        return { conflicts: false, upToDate: /Already up to date/i.test(result.stdout) };
      if ((await getGitStatus(worktree)).operation === "merge")
        return { conflicts: true, upToDate: false };
      throw new RpcError("rejected", failure(result));
    } finally {
      invalidateGitStatus(worktree);
    }
  });
}

/**
 * `git worktree list` 里检出了 `branch` 的目录;没有人检出它返回 null。
 * Windows 上 git 给的是 `C:/x/y`:换成本机的写法,和别处(按目录排队的锁、Git 状态的缓存)用的是同一个键。
 */
async function checkedOutAt(repo: string, branch: string): Promise<string | null> {
  const list = await gitOk(["worktree", "list", "--porcelain"], repo);
  for (const block of list.split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const head = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (path !== undefined && head === branch) return resolve(path);
  }
  return null;
}

export interface MergeInput {
  /** 项目目录(主仓库)。 */
  readonly repo: string;
  /** 线程的 worktree 根目录。 */
  readonly worktree: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly strategy: MergeStrategy;
  /** merge / squash 的提交说明;不给就用默认的。 */
  readonly message?: string | undefined;
  /** 基准分支没被任何目录检出时,临时 worktree 放在哪个目录下面。 */
  readonly tempRoot: string;
}

/**
 * 把线程的分支合并进基准分支。合并在检出了基准分支的目录里做(通常是项目目录;要求那里没有未提交的改动、
 * 没有进行中的合并);没人检出它就起一个临时 worktree。基准分支必须是本地分支(远端的走 PR)。
 * 线程 worktree 里不能有没提交的改动。合并冲突就整个撤销,不留半截状态,错误里列出冲突文件。
 */
export async function mergeIntoBase(input: MergeInput): Promise<{ readonly sha: string }> {
  const { repo, worktree, branch, baseBranch, strategy } = input;
  if (
    (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${baseBranch}`], repo)).code !== 0
  )
    throw new RpcError(
      "rejected",
      (await resolveBranchRef(repo, baseBranch)) === null
        ? `The base branch "${baseBranch}" was not found.`
        : `"${baseBranch}" is a remote branch and cannot be merged into locally: create a pull request instead.`,
    );
  if (!(await isClean(worktree, true)))
    throw new RpcError("rejected", "Commit or discard the changes in the worktree first.");
  const ahead = Number(
    (
      await gitOk(["rev-list", "--count", `refs/heads/${baseBranch}..refs/heads/${branch}`], repo)
    ).trim(),
  );
  if (ahead === 0)
    throw new RpcError("rejected", "There is nothing to merge: the branch has no new commits.");

  const checkedOut = await checkedOutAt(repo, baseBranch);
  let target = checkedOut;
  let temporary = false;
  if (target === null) {
    target = join(input.tempRoot, `.merge-${randomUUID().slice(0, 8)}`);
    await gitOk(["worktree", "add", target, baseBranch], repo, { timeoutMs: MERGE_TIMEOUT_MS });
    temporary = true;
  }
  const where = target;
  try {
    return await withRepoLock(where, async () => {
      try {
        if (!temporary) {
          const status = await getGitStatus(where);
          if (status.operation !== null)
            throw new RpcError("rejected", `A ${status.operation} is in progress in ${where}.`);
          if (!(await isClean(where, false)))
            throw new RpcError(
              "rejected",
              `"${baseBranch}" is checked out in ${where} with uncommitted changes. Commit or stash them first.`,
            );
        }
        const options = { env: NO_EDITOR, timeoutMs: MERGE_TIMEOUT_MS };
        const message = input.message?.trim();
        const abort = async () => {
          const files = await conflictedFiles(where);
          await git(["merge", "--abort"], where);
          await git(["reset", "--merge"], where);
          throw new RpcError(
            "rejected",
            files.length > 0
              ? `Merge conflicts in: ${files.slice(0, 20).join(", ")}. Update the branch from "${baseBranch}" first and resolve them there.`
              : "The merge failed.",
          );
        };
        if (strategy === "ff") {
          const result = await git(["merge", "--ff-only", branch], where, options);
          if (result.code !== 0)
            throw new RpcError(
              "rejected",
              `The branch cannot be fast-forwarded: "${baseBranch}" has moved on. Update the branch from it first.`,
            );
        } else if (strategy === "merge") {
          const result = await git(
            ["merge", "--no-ff", "-m", message || `Merge branch '${branch}'`, branch],
            where,
            options,
          );
          if (result.code !== 0) await abort();
        } else {
          const result = await git(["merge", "--squash", branch], where, options);
          if (result.code !== 0) await abort();
          if ((await git(["diff", "--cached", "--quiet"], where)).code === 0)
            throw new RpcError(
              "rejected",
              "There is nothing to merge: the branch adds no changes.",
            );
          const commit = await git(
            ["commit", "-m", message || `Merge branch '${branch}'`],
            where,
            options,
          );
          if (commit.code !== 0) {
            await git(["reset", "--merge"], where);
            throw new RpcError("rejected", failure(commit));
          }
        }
        return { sha: (await gitOk(["rev-parse", "--short", "HEAD"], where)).trim() };
      } finally {
        invalidateGitStatus(where);
        invalidateGitStatus(worktree);
      }
    });
  } finally {
    if (temporary) await git(["worktree", "remove", "--force", where], repo);
  }
}
