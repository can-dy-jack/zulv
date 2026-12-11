import type { ThreadWorktree, WorktreeStatus } from "@zulv/contracts";
import { useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
interface DeleteThreadOptions {
  readonly threadId: string;
  readonly worktree: ThreadWorktree | undefined;
  readonly onDelete: (discardWorktree: boolean) => void;
}
type Stage =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "confirm"; readonly status: WorktreeStatus | null };
/**
 * 删除线程。入口在标题菜单里(照 Dispatch),这里只管确认:
 * 带 worktree 的线程先查一下有多少改动会丢,再让用户选:丢弃 worktree 还是保留。
 * `dialog` 要渲染出来;`error` 是查询改动失败的原因。
 */
export function useDeleteThread({ threadId, worktree, onDelete }: DeleteThreadOptions): {
  readonly begin: () => void;
  readonly loading: boolean;
  readonly error: string | null;
  readonly dialog: ReactNode;
} {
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
  const dialog = (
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
          <Button variant="danger" onClick={() => onDelete(true)}>
            {t("deleteThread.discard")}
          </Button>
        )}
        <Button variant={status === null ? "danger" : "outline"} onClick={() => onDelete(false)}>
          {status === null ? t("common.delete") : t("deleteThread.keep")}
        </Button>
        <Button onClick={() => setStage({ kind: "idle" })}>{t("common.cancel")}</Button>
      </div>
    </Dialog>
  );
  return { begin: () => void begin(), loading: stage.kind === "loading", error, dialog };
}
