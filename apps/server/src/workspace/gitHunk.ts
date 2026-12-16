import { RpcError } from "../errors.ts";
import { captureRef } from "./checkpoint.ts";
import { git, withRepoLock } from "./git.ts";
import { safeRelativePath } from "./gitOps.ts";
import { invalidateGitStatus } from "./gitStatus.ts";

const WRITE_TIMEOUT_MS = 5 * 60 * 1000;
const DIFF_LIMIT = 2 * 1024 * 1024;

export type HunkAction = "stage" | "unstage" | "discard";

/** 一个文件的 diff 拆成文件头(第一个 `@@` 之前)和各个 hunk(每个从 `@@` 行起,到下一个 `@@` 前)。 */
export function splitFilePatch(patch: string): { header: string[]; hunks: string[][] } {
  const header: string[] = [];
  const hunks: string[][] = [];
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("@@")) hunks.push([line]);
    else (hunks.at(-1) ?? header).push(line);
  }
  return { header, hunks };
}

/** 只含一个 hunk 的补丁(文件头 + 这个 hunk),可以直接交给 `git apply`。 */
export function singleHunkPatch(patch: string, index: number, expectedHeader: string): string {
  const { header, hunks } = splitFilePatch(patch);
  const hunk = hunks[index];
  if (hunk === undefined || hunk[0] !== expectedHeader)
    throw new RpcError(
      "rejected",
      "The file changed since this diff was loaded. Refresh and try again.",
    );
  return `${[...header, ...hunk].join("\n")}\n`;
}

/**
 * 暂存 / 取消暂存 / 丢弃一个文件里的某一个 hunk:用 `git apply`(`--cached` 作用在暂存区,`--reverse` 反向)。
 * `hunk` 是界面上看到的那个 hunk 的 `@@` 行,和现在的 diff 对不上(文件又变了)就拒绝。
 * 丢弃前先把整个工作区拍成 `recoverRef` 上的快照。未跟踪的文件没有 hunk 可操作。
 */
export async function applyHunk(
  cwd: string,
  input: {
    readonly path: string;
    readonly kind: "staged" | "unstaged";
    readonly action: HunkAction;
    readonly hunkIndex: number;
    readonly hunk: string;
    readonly recoverRef: string;
  },
): Promise<void> {
  const path = safeRelativePath(input.path);
  const { kind, action } = input;
  if ((kind === "staged") !== (action === "unstage"))
    throw new RpcError("invalid", `Cannot ${action} a ${kind} hunk.`);
  await withRepoLock(cwd, async () => {
    try {
      const diff = await git(
        [
          "--literal-pathspecs",
          "diff",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "-U3",
          ...(kind === "staged" ? ["--cached"] : []),
          "--",
          path,
        ],
        cwd,
        { limit: DIFF_LIMIT },
      );
      if (diff.code !== 0 || diff.truncated)
        throw new RpcError("rejected", "Failed to read the diff.");
      const patch = singleHunkPatch(diff.stdout, input.hunkIndex, input.hunk);
      if (action === "discard") await captureRef(cwd, input.recoverRef);
      const args = [
        "apply",
        ...(action === "stage" || action === "unstage" ? ["--cached"] : []),
        ...(action === "stage" ? [] : ["--reverse"]),
        "-",
      ];
      const result = await git(args, cwd, { input: patch, timeoutMs: WRITE_TIMEOUT_MS });
      if (result.code !== 0)
        throw new RpcError("rejected", result.stderr.trim().slice(-1000) || "git apply failed.");
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}
