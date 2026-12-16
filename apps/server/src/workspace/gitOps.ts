import type { TurnDiff } from "@zulv/contracts";
import { isAbsolute, normalize, sep } from "node:path";
import { RpcError } from "../errors.ts";
import { captureRef } from "./checkpoint.ts";
import { git, gitOk, GitError, withRepoLock } from "./git.ts";
import { getGitStatus, invalidateGitStatus } from "./gitStatus.ts";

/** 碰整个工作区或会跑钩子的命令(add、commit、restore)在大仓库里可能很慢。 */
const WRITE_TIMEOUT_MS = 5 * 60 * 1000;
const DIFF_LIMIT = 2 * 1024 * 1024;
const MAX_UNTRACKED_DIR_FILES = 50;
const MAX_MESSAGE_CHARS = 20_000;
/** pathspec 一律按字面意思,不让文件名里的 `*`、`:(…)` 之类被当成通配或魔法。 */
const LITERAL = "--literal-pathspecs";

/**
 * 校验调用方给的路径:相对 `cwd`、不能是空的、不能是绝对路径、不能跳出 `cwd`。
 * 返回统一成 `/` 分隔的相对路径(目录保留结尾的 `/`)。
 */
export function safeRelativePath(path: string): string {
  const slashed = path.replaceAll("\\", "/");
  const normalized = normalize(slashed).split(sep).join("/");
  const escapes = normalized === ".." || normalized.startsWith("../");
  if (slashed === "" || isAbsolute(slashed) || escapes || slashed.includes("\0"))
    throw new RpcError("invalid", "The path is outside the workspace.");
  return slashed.endsWith("/") && !normalized.endsWith("/") ? `${normalized}/` : normalized;
}

const safePaths = (paths: ReadonlyArray<string>) => paths.map(safeRelativePath);

function wrap(error: unknown): never {
  if (error instanceof RpcError) throw error;
  if (error instanceof GitError)
    throw new RpcError("rejected", error.stderr.trim() || error.message);
  throw error;
}

/** 暂存或取消暂存;`paths` 为 null 是整个工作目录。 */
export async function setStaged(
  cwd: string,
  paths: ReadonlyArray<string> | null,
  staged: boolean,
): Promise<void> {
  const targets = paths === null ? ["."] : safePaths(paths);
  return await withRepoLock(cwd, async () => {
    try {
      if (staged)
        await gitOk([LITERAL, "add", "-A", "--", ...targets], cwd, { timeoutMs: WRITE_TIMEOUT_MS });
      else
        await gitOk([LITERAL, "reset", "-q", "--", ...targets], cwd, {
          timeoutMs: WRITE_TIMEOUT_MS,
        });
    } catch (error) {
      wrap(error);
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}

/**
 * 丢弃改动(不可逆,调用方要先让用户确认)。`scope: "all"`:未跟踪的删掉,新增(已暂存)的从暂存区和磁盘上删掉,
 * 其余恢复成 HEAD 里的样子(暂存区和工作区一起);`"unstaged"`:只丢工作区相对暂存区的改动(暂存的留着)。
 * 动手前先把整个工作区拍成 `recoverRef` 上的快照,万一丢错了可以 `git checkout <ref> -- <path>` 找回。
 */
export async function discardChanges(
  cwd: string,
  paths: ReadonlyArray<string>,
  recoverRef: string,
  scope: "all" | "unstaged" = "all",
): Promise<void> {
  const requested = safePaths(paths);
  if (requested.length === 0) return;
  return await withRepoLock(cwd, async () => {
    try {
      const status = await getGitStatus(cwd);
      const byPath = new Map(status.files.map((file) => [file.path, file]));
      const clean: string[] = [];
      const remove: string[] = [];
      const restore: string[] = [];
      const restoreWorktree: string[] = [];
      for (const path of requested) {
        const file = byPath.get(path);
        if (file === undefined) throw new RpcError("not_found", `No changes to discard: ${path}`);
        if (file.unstaged === "untracked") clean.push(path);
        else if (scope === "unstaged" && file.unstaged !== null && file.unstaged !== "conflicted")
          restoreWorktree.push(path);
        else if (scope === "unstaged")
          throw new RpcError("not_found", `No unstaged changes to discard: ${path}`);
        else if (file.staged === "added" || file.staged === "copied" || file.staged === "renamed") {
          remove.push(path);
          if (file.origPath !== undefined && file.staged === "renamed") restore.push(file.origPath);
        } else restore.push(path);
      }
      await captureRef(cwd, recoverRef);
      const options = { timeoutMs: WRITE_TIMEOUT_MS };
      if (clean.length > 0)
        await gitOk([LITERAL, "clean", "-f", "-d", "-q", "--", ...clean], cwd, options);
      if (remove.length > 0)
        await gitOk([LITERAL, "rm", "-r", "-f", "-q", "--", ...remove], cwd, options);
      if (restoreWorktree.length > 0)
        await gitOk([LITERAL, "restore", "--worktree", "--", ...restoreWorktree], cwd, options);
      if (restore.length > 0)
        await gitOk(
          [LITERAL, "restore", "--source=HEAD", "--staged", "--worktree", "--", ...restore],
          cwd,
          options,
        );
    } catch (error) {
      wrap(error);
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}

export interface CommitResult {
  readonly sha: string;
  readonly subject: string;
}

/** 把暂存区提交掉(`stageAll` 先把整个工作目录暂存);用用户自己的 git 身份,钩子照常跑。 */
export async function commitChanges(
  cwd: string,
  input: { readonly message: string; readonly stageAll: boolean },
): Promise<CommitResult> {
  const message = input.message.trim();
  if (message === "") throw new RpcError("invalid", "The commit message is empty.");
  if (message.length > MAX_MESSAGE_CHARS)
    throw new RpcError("invalid", "The commit message is too long.");
  return await withRepoLock(cwd, async () => {
    try {
      const options = { timeoutMs: WRITE_TIMEOUT_MS };
      if (input.stageAll) await gitOk([LITERAL, "add", "-A", "--", "."], cwd, options);
      // 退出码 1 = 暂存区和 HEAD 有差别
      const staged = await git(["diff", "--cached", "--quiet"], cwd);
      if (staged.code === 0 && !(await isMerging(cwd)))
        throw new RpcError("rejected", "There is nothing staged to commit.");
      const result = await git(["commit", "-m", message], cwd, {
        ...options,
        env: { GIT_EDITOR: "true" },
      });
      if (result.code !== 0) {
        const output = (result.stderr.trim() || result.stdout.trim()).slice(-2000);
        throw new RpcError(
          "rejected",
          /tell me who you are|empty ident|unable to auto-detect/i.test(output)
            ? "Git does not know who you are: set user.name and user.email."
            : output || "git commit failed.",
        );
      }
      const sha = (await gitOk(["rev-parse", "--short", "HEAD"], cwd)).trim();
      return { sha, subject: message.split("\n")[0]! };
    } catch (error) {
      return wrap(error);
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}

async function isMerging(cwd: string): Promise<boolean> {
  return (await git(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], cwd)).code === 0;
}

const DIFF_ARGS = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];

/** 工作目录里一个文件(或未跟踪的目录)的改动:已暂存的(对 HEAD)、未暂存的(对暂存区)、未跟踪的(整个文件算新增)。 */
export async function fileDiff(
  cwd: string,
  input: {
    readonly path: string;
    readonly origPath?: string | undefined;
    readonly kind: "staged" | "unstaged" | "untracked";
  },
): Promise<TurnDiff> {
  const path = safeRelativePath(input.path);
  const origPath = input.origPath === undefined ? [] : [safeRelativePath(input.origPath)];
  if (input.kind === "untracked") return untrackedDiff(cwd, path);
  const result = await git(
    [
      LITERAL,
      ...DIFF_ARGS,
      ...(input.kind === "staged" ? ["--cached"] : []),
      "--",
      path,
      ...origPath,
    ],
    cwd,
    { limit: DIFF_LIMIT },
  );
  if (result.code !== 0 && !result.truncated)
    throw new RpcError("rejected", "Failed to compute the diff.");
  return { patch: result.stdout, truncated: result.truncated };
}

async function untrackedDiff(cwd: string, path: string): Promise<TurnDiff> {
  // 只给没被忽略的未跟踪文件看:被忽略的(.env 之类)要走需要写权限的 readWorkspaceFile
  const listed = await gitOk(
    [LITERAL, "ls-files", "--others", "--exclude-standard", "-z", "--", path],
    cwd,
  );
  const files = listed.split("\0").filter((file) => file !== "");
  const parts: string[] = [];
  let size = 0;
  let truncated = files.length > MAX_UNTRACKED_DIR_FILES;
  for (const file of files.slice(0, MAX_UNTRACKED_DIR_FILES)) {
    // --no-index 有差异时退出码是 1
    const result = await git([LITERAL, ...DIFF_ARGS, "--no-index", "--", "/dev/null", file], cwd, {
      limit: DIFF_LIMIT - size,
    });
    parts.push(result.stdout);
    size += result.stdout.length;
    if (result.truncated || size >= DIFF_LIMIT) {
      truncated = true;
      break;
    }
  }
  return { patch: parts.join(""), truncated };
}
