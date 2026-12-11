import { isActiveRunStatus, isScratchProject, type RunStatus } from "@zulv/contracts";
import { randomUUID } from "node:crypto";
import { RpcError } from "../errors.ts";
import { ref } from "../messages.ts";
import type { Sink } from "../orchestration/sink.ts";
import type { Db } from "../persistence/db.ts";
import { getProject, markProjectRemoved } from "./projects.ts";
import { removeKeptWorktrees } from "./worktreeCleanup.ts";

/**
 * 移除项目(只从 zulv 里移除,项目目录不动):先把它的线程全部删掉(走 `thread.delete`,
 * 会话、终端、附件、检查点、worktree 的善后照旧),选了丢弃 worktree 时再删掉它之前保留下来的,
 * 最后给项目打上移除标记。有线程在运行或排队就整个拒绝;检查和派发在同一个同步段里,不会删到一半被拒。
 */
export async function removeProject(
  deps: { readonly db: Db; readonly sink: Pick<Sink, "dispatch">; readonly worktreeRoot: string },
  input: { readonly projectId: string; readonly discardWorktrees: boolean },
): Promise<void> {
  const { db, sink, worktreeRoot } = deps;
  const project = getProject(db, input.projectId);
  if (project === null) throw new RpcError("not_found", ref("project.missing"));
  if (isScratchProject(project)) throw new RpcError("invalid", ref("project.notRemovable"));
  const threadIds = (
    db.prepare("SELECT thread_id FROM projection_threads WHERE project_id = ?").all(project.id) as {
      thread_id: string;
    }[]
  ).map((row) => row.thread_id);
  const statuses = db
    .prepare(
      "SELECT status FROM projection_runs WHERE thread_id IN (SELECT thread_id FROM projection_threads WHERE project_id = ?)",
    )
    .all(project.id) as { status: RunStatus }[];
  if (statuses.some(({ status }) => status === "queued" || isActiveRunStatus(status)))
    throw new RpcError("rejected", ref("project.busy"));
  for (const threadId of threadIds)
    sink.dispatch({
      type: "thread.delete",
      commandId: randomUUID(),
      threadId,
      discardWorktree: input.discardWorktrees,
    });
  if (input.discardWorktrees && project.isGit)
    await removeKeptWorktrees(db, worktreeRoot, project, new Set(threadIds));
  markProjectRemoved(db, project.id);
}
