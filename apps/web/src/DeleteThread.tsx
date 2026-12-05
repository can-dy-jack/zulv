import type { ThreadWorktree, WorktreeStatus } from "@zulv/contracts";
import { useState } from "react";
import { connection } from "./runtime.ts";

interface DeleteThreadProps {
  readonly threadId: string;
  readonly worktree: ThreadWorktree | undefined;
  /** 有运行中或排队中的消息时不能删除。 */
  readonly busy: boolean;
  readonly onDelete: (discardWorktree: boolean) => void;
}

type Stage =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "confirm"; readonly status: WorktreeStatus | null };

/** 删除线程。带 worktree 的线程先查一下有多少改动会丢,再让用户选:丢弃 worktree 还是保留。 */
export function DeleteThread({ threadId, worktree, busy, onDelete }: DeleteThreadProps) {
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);

  async function begin() {
    setError(null);
    setStage({ kind: "loading" });
    try {
      const status =
        worktree === undefined ? null : await connection.request("getWorktreeStatus", { threadId });
      setStage({ kind: "confirm", status });
    } catch (reason) {
      setStage({ kind: "idle" });
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  if (stage.kind === "idle" || stage.kind === "loading")
    return (
      <span className="delete-thread">
        <button
          type="button"
          disabled={busy || stage.kind === "loading"}
          title={busy ? "先停止运行并取消排队" : undefined}
          onClick={() => void begin()}
        >
          删除线程
        </button>
        {error !== null && <span className="form-error">{error}</span>}
      </span>
    );

  const { status } = stage;
  return (
    <div className="delete-confirm">
      {status === null ? (
        <span>删除这个线程?项目目录不受影响。</span>
      ) : (
        <span>
          此线程有独立的 worktree <code>{status.branch}</code>
          {status.exists ? `:${status.changedFiles} 个文件有未提交的改动` : ":目录已经不存在"}
          ,分支上有 {status.commitsAhead} 个项目当前分支里没有的提交。
        </span>
      )}
      <span className="delete-actions">
        {status !== null && (
          <button type="button" className="danger" onClick={() => onDelete(true)}>
            删除并丢弃 worktree 和分支
          </button>
        )}
        <button type="button" onClick={() => onDelete(false)}>
          {status === null ? "删除" : "只删除线程,保留 worktree"}
        </button>
        <button type="button" onClick={() => setStage({ kind: "idle" })}>
          取消
        </button>
      </span>
    </div>
  );
}
