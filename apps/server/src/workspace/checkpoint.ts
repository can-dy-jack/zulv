import type { CheckpointFile } from "@zulv/contracts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { nowIso, type Db } from "../persistence/db.ts";
import type { CheckpointService } from "../orchestration/executors.ts";
import { getRun, getThread } from "../orchestration/projection.ts";
import { getProject } from "./projects.ts";
import type { Sink } from "../orchestration/sink.ts";
import { worktreeBaseRef } from "./worktree.ts";

const DEFAULT_DIFF_LIMIT = 2 * 1024 * 1024;
const IDENTITY = {
  GIT_AUTHOR_NAME: "ade",
  GIT_AUTHOR_EMAIL: "ade@local",
  GIT_COMMITTER_NAME: "ade",
  GIT_COMMITTER_EMAIL: "ade@local",
};

interface GitResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

/** 参数走数组,不拼 shell 字符串。stdout 超过 limit 就截断并结束子进程。 */
function git(
  args: ReadonlyArray<string>,
  cwd: string,
  options: { env?: Record<string, string>; limit?: number } = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const limit = options.limit ?? Number.POSITIVE_INFINITY;
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    let size = 0;
    let truncated = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const room = limit - size;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, room));
        size = limit;
        truncated = true;
        child.kill();
      } else {
        chunks.push(chunk);
        size += chunk.length;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(chunks).toString("utf8"),
        stderr: Buffer.concat(errors).toString("utf8"),
        truncated,
      }),
    );
  });
}

async function gitOk(args: ReadonlyArray<string>, cwd: string, env?: Record<string, string>) {
  const result = await git(args, cwd, env === undefined ? {} : { env });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** 线程删除时清掉它的全部检查点 ref;被 ref 引用的对象这样才能被 git gc 回收。幂等。 */
export async function deleteThreadCheckpointRefs(repo: string, threadId: string): Promise<void> {
  const refs = (
    await gitOk(["for-each-ref", "--format=%(refname)", `refs/ade/checkpoints/${threadId}/`], repo)
  )
    .split("\n")
    .filter((ref) => ref !== "");
  for (const ref of refs) await gitOk(["update-ref", "-d", ref], repo);
}

export const checkpointRef = (threadId: string, ordinal: number, kind: "baseline" | "final") =>
  `refs/ade/checkpoints/${threadId}/${ordinal}-${kind}`;

const CHECKPOINT_KINDS = ["baseline", "final"] as const;

export async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await git(["rev-parse", "--verify", "--quiet", ref], cwd)).code === 0;
}

/** 回退后删掉序号 ≥ `fromOrdinal` 的检查点 ref(那些回合没了,序号会被新回合复用)。幂等。 */
export async function pruneCheckpointRefs(
  repo: string,
  threadId: string,
  fromOrdinal: number,
): Promise<void> {
  const prefix = `refs/ade/checkpoints/${threadId}/`;
  const refs = (await gitOk(["for-each-ref", "--format=%(refname)", prefix], repo))
    .split("\n")
    .filter((ref) => {
      const match = /^(\d+)-(?:baseline|final)$/.exec(ref.slice(prefix.length));
      return match !== null && Number(match[1]) >= fromOrdinal;
    });
  for (const ref of refs) await gitOk(["update-ref", "-d", ref], repo);
}

/** 分支线程:把源线程第 `from` 轮的检查点 ref 复制成本线程第 `to` 轮的(源 ref 不存在就跳过)。幂等。 */
export async function copyCheckpointRefs(
  repo: string,
  input: {
    readonly sourceThreadId: string;
    readonly threadId: string;
    readonly refs: ReadonlyArray<{ readonly from: number; readonly to: number }>;
  },
): Promise<void> {
  for (const { from, to } of input.refs)
    for (const kind of CHECKPOINT_KINDS) {
      const source = checkpointRef(input.sourceThreadId, from, kind);
      if (await refExists(repo, source))
        await gitOk(["update-ref", checkpointRef(input.threadId, to, kind), source], repo);
    }
}

interface WorkspaceChange {
  /** `A`:现在有、目标里没有;`D`:目标里有、现在没有;其余(`M`、`T`)是内容或类型变了。 */
  readonly status: string;
  /** 相对 cwd 的路径。 */
  readonly path: string;
}

/**
 * 工作区(cwd 这棵子树,含未跟踪文件、尊重 .gitignore)和 `targetRef` 比有哪些不同。
 * 先把当前工作区拍成一个临时 ref,比完就删掉;不动用户的暂存区。
 */
async function compareWorkspace<T>(
  cwd: string,
  read: (snapshot: string) => Promise<T>,
): Promise<T> {
  const snapshot = `refs/ade/tmp/${randomUUID()}`;
  await captureRef(cwd, snapshot);
  try {
    return await read(snapshot);
  } finally {
    await git(["update-ref", "-d", snapshot], cwd).catch(() => {});
  }
}

function parseNameStatus(output: string): WorkspaceChange[] {
  const fields = output.split("\0");
  const changes: WorkspaceChange[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const status = fields[index]!;
    const path = fields[index + 1]!;
    if (status !== "" && path !== "") changes.push({ status: status[0]!, path });
  }
  return changes;
}

/** 还原到 `targetRef` 会动到的文件(增删行数是"现在 → 目标"的)。 */
export async function previewWorkspaceRestore(
  cwd: string,
  targetRef: string,
): Promise<CheckpointFile[]> {
  return compareWorkspace(cwd, async (snapshot) =>
    parseNumstat(
      await gitOk(
        ["diff", "--numstat", "-z", "--no-renames", "--relative", snapshot, targetRef, "--", "."],
        cwd,
      ),
    ),
  );
}

/**
 * 把工作区(cwd 这棵子树)还原成 `targetRef` 里的样子:目标里有的文件写回目标的内容,之后新建的删掉。
 * 只动和目标不同的文件(被 .gitignore 的不动);用临时 index 写文件,不碰用户的暂存区,也不产生提交。
 * 返回动了哪些文件。
 */
export async function restoreWorkspace(cwd: string, targetRef: string): Promise<string[]> {
  const changes = await compareWorkspace(cwd, async (snapshot) =>
    parseNameStatus(
      await gitOk(
        [
          "diff",
          "--name-status",
          "-z",
          "--no-renames",
          "--relative",
          targetRef,
          snapshot,
          "--",
          ".",
        ],
        cwd,
      ),
    ),
  );
  if (changes.length === 0) return [];
  const write = changes.filter((change) => change.status !== "A").map((change) => change.path);
  const remove = changes.filter((change) => change.status === "A").map((change) => change.path);
  if (write.length > 0) {
    const gitDir = (await gitOk(["rev-parse", "--absolute-git-dir"], cwd)).trim();
    const index = join(gitDir, `ade-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await gitOk(["read-tree", targetRef], cwd, env);
      // 临时 index 里是目标的整棵树;checkout-index 的路径和上面 --relative 的一样,都相对 cwd
      await gitOk(["checkout-index", "-f", "--", ...write], cwd, env);
    } finally {
      await rm(index, { force: true });
    }
  }
  for (const path of remove) await rm(join(cwd, path), { force: true });
  return changes.map((change) => change.path);
}

/**
 * 用临时 index 把工作区(含未跟踪文件,尊重 .gitignore)写成一个提交并挂在隐藏 ref 上。
 * 不动用户的暂存区,也不在用户分支上产生提交。
 */
export async function captureRef(cwd: string, ref: string): Promise<void> {
  const gitDir = (await gitOk(["rev-parse", "--absolute-git-dir"], cwd)).trim();
  const index = join(gitDir, `ade-index-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index, ...IDENTITY };
  try {
    const hasHead = (await git(["rev-parse", "--verify", "--quiet", "HEAD"], cwd)).code === 0;
    await gitOk(hasHead ? ["read-tree", "HEAD"] : ["read-tree", "--empty"], cwd, env);
    await gitOk(["add", "-A", "--", "."], cwd, env);
    const tree = (await gitOk(["write-tree"], cwd, env)).trim();
    const commit = (
      await gitOk(
        ["commit-tree", tree, ...(hasHead ? ["-p", "HEAD"] : []), "-m", "ade checkpoint"],
        cwd,
        env,
      )
    ).trim();
    await gitOk(["update-ref", ref, commit], cwd);
  } finally {
    await rm(index, { force: true });
  }
}

export function parseNumstat(output: string): CheckpointFile[] {
  const fields = output.split("\0");
  const files: CheckpointFile[] = [];
  for (const field of fields) {
    if (field === "") continue;
    const [additions, deletions, ...rest] = field.split("\t");
    const path = rest.join("\t");
    if (additions === undefined || deletions === undefined || path === "") continue;
    // 二进制文件的增删行数是 "-"
    files.push({
      path,
      additions: additions === "-" ? 0 : Number(additions),
      deletions: deletions === "-" ? 0 : Number(deletions),
    });
  }
  return files;
}

export interface CheckpointServiceOptions {
  readonly db: Db;
  readonly sink: Sink;
  readonly diffLimitBytes?: number;
}

export function createCheckpointService({
  db,
  sink,
  diffLimitBytes = DEFAULT_DIFF_LIMIT,
}: CheckpointServiceOptions): CheckpointService & {
  getTurnDiff(input: {
    threadId: string;
    runId: string;
  }): Promise<{ patch: string; truncated: boolean }>;
  /** 整分支 diff:worktree 从项目 HEAD 切出以来的全部改动(含未提交、未跟踪)。线程没有 worktree 时为 null。 */
  getWorktreeDiff(input: {
    threadId: string;
  }): Promise<{ patch: string; truncated: boolean } | null>;
  /** 把工作区还原到第 `ordinal` 轮开始前的检查点会动哪些文件;没有那个检查点(或不是 Git 项目)时为 null。 */
  previewRestore(threadId: string, ordinal: number): Promise<CheckpointFile[] | null>;
} {
  const gitRoot = (threadId: string) => {
    const thread = getThread(db, threadId);
    const project = thread === null ? null : getProject(db, thread.projectId);
    return thread !== null && project?.isGit === true ? thread.cwd : null;
  };

  /** 检查点 ref 存在仓库里(worktree 共用),对 ref 的操作在项目目录里做:线程的 worktree 可能还没建。 */
  const repoOf = (threadId: string) => {
    const thread = getThread(db, threadId);
    const project = thread === null ? null : getProject(db, thread.projectId);
    return project?.isGit === true ? project.rootPath : null;
  };

  return {
    async restoreBaseline(threadId, ordinal) {
      const cwd = gitRoot(threadId);
      if (cwd === null) throw new Error("This project is not a Git repository.");
      const baseline = checkpointRef(threadId, ordinal, "baseline");
      if (!(await refExists(cwd, baseline)))
        throw new Error("There is no checkpoint for this turn.");
      await restoreWorkspace(cwd, baseline);
    },

    async prune(threadId, fromOrdinal) {
      const repo = repoOf(threadId);
      if (repo !== null) await pruneCheckpointRefs(repo, threadId, fromOrdinal);
    },

    async copyFrom(input) {
      const repo = repoOf(input.threadId);
      if (repo !== null) await copyCheckpointRefs(repo, input);
    },

    async previewRestore(threadId, ordinal) {
      const cwd = gitRoot(threadId);
      if (cwd === null || !existsSync(cwd)) return null;
      const baseline = checkpointRef(threadId, ordinal, "baseline");
      if (!(await refExists(cwd, baseline))) return null;
      return previewWorkspaceRestore(cwd, baseline);
    },

    async captureBaseline({ threadId, runOrdinal, cwd }) {
      if (gitRoot(threadId) === null) return;
      await captureRef(cwd, checkpointRef(threadId, runOrdinal, "baseline"));
    },

    async captureFinal(runId) {
      const run = getRun(db, runId);
      if (run === null) return;
      const cwd = gitRoot(run.threadId);
      if (cwd === null) return;
      const baseline = checkpointRef(run.threadId, run.ordinal, "baseline");
      const final = checkpointRef(run.threadId, run.ordinal, "final");
      // 基线没捕获到(失败只记日志):没有可比的起点,不显示改动入口
      if ((await git(["rev-parse", "--verify", "--quiet", baseline], cwd)).code !== 0) return;
      await captureRef(cwd, final);
      const numstat = await gitOk(
        ["diff", "--numstat", "-z", "--no-renames", baseline, final],
        cwd,
      );
      const capturedAt = nowIso();
      sink.write(run.threadId, [
        {
          type: "checkpoint.captured",
          threadId: run.threadId,
          occurredAt: capturedAt,
          payload: { runId, threadId: run.threadId, capturedAt, files: parseNumstat(numstat) },
        },
      ]);
    },

    async getTurnDiff({ threadId, runId }) {
      const run = getRun(db, runId);
      const cwd = gitRoot(threadId);
      if (run === null || run.threadId !== threadId || cwd === null)
        throw new Error("No checkpoint for this run.");
      const baseline = checkpointRef(threadId, run.ordinal, "baseline");
      const final = checkpointRef(threadId, run.ordinal, "final");
      const result = await git(
        ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", baseline, final],
        cwd,
        { limit: diffLimitBytes },
      );
      if (result.code !== 0 && !result.truncated) throw new Error("Failed to compute the diff.");
      return { patch: result.stdout, truncated: result.truncated };
    },

    async getWorktreeDiff({ threadId }) {
      const thread = getThread(db, threadId);
      const project = thread === null ? null : getProject(db, thread.projectId);
      if (thread === null || project === null || thread.worktree === undefined) return null;
      const worktree = thread.worktree;
      if (!existsSync(join(worktree.path, ".git")))
        throw new Error("The worktree has not been created yet.");
      // 对比基准:创建时记下的 base ref;旧数据没有就退回 merge-base
      const repo = project.rootPath;
      let base: string | null = null;
      const baseRef = worktreeBaseRef(threadId);
      if ((await git(["rev-parse", "--verify", "--quiet", baseRef], repo)).code === 0)
        base = (await gitOk(["rev-parse", baseRef], repo)).trim();
      else {
        const mb = await git(["merge-base", worktree.branch, "HEAD"], repo);
        if (mb.code === 0 && mb.stdout.trim() !== "") base = mb.stdout.trim();
      }
      if (base === null) throw new Error("No base commit recorded for this worktree.");
      // diff 要含未跟踪文件:先把工作区(尊重 .gitignore)快照成一个临时 ref,再跟 base 比
      const snapRef = `refs/ade/checkpoints/${threadId}/branch-snapshot`;
      await captureRef(worktree.path, snapRef);
      try {
        const result = await git(
          ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", base, snapRef],
          worktree.path,
          { limit: diffLimitBytes },
        );
        if (result.code !== 0 && !result.truncated) throw new Error("Failed to compute the diff.");
        return { patch: result.stdout, truncated: result.truncated };
      } finally {
        await git(["update-ref", "-d", snapRef], repo).catch(() => {});
      }
    },
  };
}
