import type { ThreadWorktree, WorktreeStatus } from "@zulv/contracts";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "./i18n/index.ts";
import { errorText } from "./i18n/messages.ts";
import { connection } from "./runtime.ts";
import { Dialog } from "./ui/Dialog.tsx";

interface DeleteThreadProps {
  readonly threadId: string;
  readonly worktree: ThreadWorktree | undefined;
  /** 有运行中或排队中的消息时不能删除。 */
  readonly busy: boolean;
  readonly onDelete: (discardWorktree: boolean) => void;
  readonly className?: string | undefined;
}

type Stage =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "confirm"; readonly status: WorktreeStatus | null };

/** 删除线程。带 worktree 的线程先查一下有多少改动会丢,再让用户选:丢弃 worktree 还是保留。 */
export function DeleteThread({ threadId, worktree, busy, onDelete, className }: DeleteThreadProps) {
  const { t } = useTranslation();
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
      setError(errorText(reason));
    }
  }

  const status = stage.kind === "confirm" ? stage.status : null;
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={t("deleteThread.label")}
        title={busy ? t("deleteThread.busy") : t("deleteThread.label")}
        disabled={busy || stage.kind === "loading"}
        onClick={() => void begin()}
      >
        <Trash2 size={15} strokeWidth={1.75} aria-hidden />
      </button>
      {error !== null && <span className="form-error">{error}</span>}
      <Dialog
        open={stage.kind === "confirm"}
        onOpenChange={(open) => !open && setStage({ kind: "idle" })}
        title={t("deleteThread.label")}
        description={
          status === null
            ? t("deleteThread.plain")
            : status.exists
              ? t("deleteThread.worktreeChanged", {
                  branch: status.branch,
                  files: status.changedFiles,
                  ahead: status.commitsAhead,
                })
              : t("deleteThread.worktreeGone", {
                  branch: status.branch,
                  ahead: status.commitsAhead,
                })
        }
      >
        <div className="delete-actions">
          {status !== null && (
            <button type="button" className="danger" onClick={() => onDelete(true)}>
              {t("deleteThread.discard")}
            </button>
          )}
          <button type="button" onClick={() => onDelete(false)}>
            {status === null ? t("common.delete") : t("deleteThread.keep")}
          </button>
          <button type="button" onClick={() => setStage({ kind: "idle" })}>
            {t("common.cancel")}
          </button>
        </div>
      </Dialog>
    </>
  );
}
