import type { ThreadWorktree, WorktreeStatus } from "@zulv/contracts";
import { useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
/** 要删除的线程。 */
export interface DeleteTarget {
  readonly threadId: string;
  readonly worktree: ThreadWorktree | undefined;
}
interface DeleteThreadOptions {
  readonly onDelete: (target: DeleteTarget, discardWorktree: boolean) => void;
}
type Stage =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly target: DeleteTarget }
  | {
      readonly kind: "confirm";
      readonly target: DeleteTarget;
      readonly status: WorktreeStatus | null;
    };
/**
 * 删除线程。入口在标题菜单和侧栏的右键菜单里,这里只管确认:
 * 带 worktree 的线程先查一下有多少改动会丢,再让用户选:丢弃 worktree 还是保留。
 * `dialog` 要渲染出来;`error` 是查询改动失败的原因;`loading` 是正在查哪个线程。
 */
export function useDeleteThread({ onDelete }: DeleteThreadOptions): {
  readonly begin: (target: DeleteTarget) => void;
  readonly loading: string | null;
  readonly error: string | null;
  readonly clearError: () => void;
  readonly dialog: ReactNode;
} {
  const { t } = useTranslation();
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  async function begin(target: DeleteTarget) {
    setError(null);
    setStage({ kind: "loading", target });
    try {
      const status =
        target.worktree === undefined
          ? null
          : await connection.request("getWorktreeStatus", { threadId: target.threadId });
      setStage({ kind: "confirm", target, status });
    } catch (reason) {
      setStage({ kind: "idle" });
      setError(errorText(reason));
    }
  }
  const confirm = (discardWorktree: boolean) => {
    if (stage.kind !== "confirm") return;
    setStage({ kind: "idle" });
    onDelete(stage.target, discardWorktree);
  };
  const status = stage.kind === "confirm" ? stage.status : null;
  // 还有别的线程在用同一个 worktree:删这个线程不会动它,也就没有"丢弃"可选
  const shared = status !== null && (status.sharedBy ?? 0) > 0;
  const dialog = (
    <Dialog
      open={stage.kind === "confirm"}
      onOpenChange={(open) => !open && setStage({ kind: "idle" })}
      title={t("deleteThread.label")}
      description={
        status === null
          ? t("deleteThread.plain")
          : shared
            ? t("deleteThread.worktreeShared", {
                count: status.sharedBy ?? 0,
                branch: status.branch,
              })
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
        {status !== null && !shared && (
          <Button variant="danger" onClick={() => confirm(true)}>
            {t("deleteThread.discard")}
          </Button>
        )}
        <Button
          variant={status === null || shared ? "danger" : "outline"}
          onClick={() => confirm(false)}
        >
          {status === null || shared ? t("common.delete") : t("deleteThread.keep")}
        </Button>
        <Button onClick={() => setStage({ kind: "idle" })}>{t("common.cancel")}</Button>
      </div>
    </Dialog>
  );
  return {
    begin: (target) => void begin(target),
    loading: stage.kind === "loading" ? stage.target.threadId : null,
    error,
    clearError: () => setError(null),
    dialog,
  };
}
