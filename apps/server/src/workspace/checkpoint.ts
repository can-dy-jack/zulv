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
} {
  const gitRoot = (threadId: string) => {
    const thread = getThread(db, threadId);
    const project = thread === null ? null : getProject(db, thread.projectId);
    return thread !== null && project?.isGit === true ? thread.cwd : null;
  };

  return {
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
