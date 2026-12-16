import type { GitStatus, MergeStrategy, ThreadWorktree } from "@zulv/contracts";
import { GitMerge, GitPullRequestArrow, Wrench } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./WorktreeBar.module.css";

interface WorktreeBarProps {
  readonly threadId: string;
  readonly status: GitStatus;
  readonly worktree: ThreadWorktree;
  readonly refresh: () => void;
  readonly canWrite: boolean;
}

function MergeDialog({
  threadId,
  worktree,
  open,
  onOpenChange,
  onDone,
}: {
  readonly threadId: string;
  readonly worktree: ThreadWorktree;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDone: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [strategy, setStrategy] = useState<MergeStrategy>("merge");
  const [message, setMessage] = useState("");
  const [cleanup, setCleanup] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = worktree.baseBranch ?? "";
  const merge = async () => {
    setPending(true);
    setError(null);
    try {
      const result = await connection.request("mergeWorktree", {
        threadId,
        strategy,
        ...(message.trim() === "" || strategy === "ff" ? {} : { message: message.trim() }),
        cleanup,
      });
      setMessage("");
      onOpenChange(false);
      onDone(
        t(result.cleaned ? "worktreeBar.mergedCleaned" : "worktreeBar.merged", {
          sha: result.sha,
          base,
        }),
      );
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("worktreeBar.mergeTitle", { branch: worktree.branch, base })}
      description={t("worktreeBar.mergeHint", { base })}
    >
      <div className={styles.dialog}>
        <SegmentedControl
          label={t("worktreeBar.strategy")}
          value={strategy}
          onChange={setStrategy}
          options={[
            { value: "merge", label: t("worktreeBar.strategyMerge") },
            { value: "squash", label: t("worktreeBar.strategySquash") },
            { value: "ff", label: t("worktreeBar.strategyFf") },
          ]}
        />
        <div className={styles.note}>{t(`worktreeBar.strategyHint.${strategy}`, { base })}</div>
        {strategy !== "ff" && (
          <textarea
            rows={3}
            value={message}
            placeholder={t("worktreeBar.messagePlaceholder", { branch: worktree.branch })}
            aria-label={t("worktreeBar.messagePlaceholder", { branch: worktree.branch })}
            onChange={(event) => setMessage(event.target.value)}
          />
        )}
        <label className={styles.inline}>
          <Switch
            size="sm"
            checked={cleanup}
            onCheckedChange={setCleanup}
            aria-label={t("worktreeBar.cleanup")}
          />
          <span>{t("worktreeBar.cleanup")}</span>
        </label>
        {cleanup && <div className={styles.note}>{t("worktreeBar.cleanupHint")}</div>}
        {error !== null && <div className="form-error">{error}</div>}
        <div className="delete-actions">
          <Button variant="primary" disabled={pending} onClick={() => void merge()}>
            {pending ? t("worktreeBar.merging") : t("worktreeBar.merge", { base })}
          </Button>
          <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * worktree 线程在源代码管理里的"回到基准分支":显示相对基准分支领先、落后多少,
 * 能把基准分支更新进来(冲突留在 worktree 里解决),也能把线程的分支合并回去(可选合并后清理 worktree)。
 */
export function WorktreeBar({ threadId, status, worktree, refresh, canWrite }: WorktreeBarProps) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState(false);
  const base = worktree.baseBranch;
  if (!canWrite) return null;
  const rerun = async () => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result = await connection.request("rerunWorktreeSetup", { threadId });
      if (!result.ran) setNotice(t("worktreeBar.setupNotConfigured"));
      else if (result.ok) setNotice(t("worktreeBar.setupRan"));
      else setError(t("worktreeBar.setupFailed", { tail: result.tail }));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
      refresh();
    }
  };
  const ahead = status.baseAhead ?? 0;
  const behind = status.baseBehind ?? 0;
  const dirty = status.files.length > 0;

  const update = async () => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result = await connection.request("updateWorktreeFromBase", { threadId });
      setNotice(
        t(
          result.conflicts
            ? "worktreeBar.updateConflicts"
            : result.upToDate
              ? "worktreeBar.upToDate"
              : "worktreeBar.updated",
          { base },
        ),
      );
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
      refresh();
    }
  };

  return (
    <div className={styles.root} data-worktree-bar>
      <div className={styles.line}>
        <span className={styles.base} title={t("worktreeBar.baseTitle")}>
          {base !== undefined && t("worktreeBar.basedOn", { base })}
          <span className={styles.muted}>
            {ahead > 0 ? `↑${ahead}` : ""} {behind > 0 ? `↓${behind}` : ""}
          </span>
        </span>
        <span className={styles.buttons}>
          <Button
            size="xs"
            variant="ghost"
            icon
            aria-label={t("worktreeBar.rerunSetup")}
            title={t("worktreeBar.rerunSetupHint")}
            disabled={pending}
            onClick={() => void rerun()}
          >
            <Wrench size={13} strokeWidth={1.75} aria-hidden />
          </Button>
          {base !== undefined && behind > 0 && (
            <Button
              size="xs"
              variant="outline"
              disabled={pending || dirty}
              title={dirty ? t("worktreeBar.commitFirst") : undefined}
              onClick={() => void update()}
            >
              <GitPullRequestArrow size={13} strokeWidth={1.75} aria-hidden />
              {pending ? t("gitPanel.syncing") : t("worktreeBar.update", { base })}
            </Button>
          )}
          {base !== undefined && ahead > 0 && (
            <Button
              size="xs"
              variant="outline"
              disabled={pending || dirty}
              title={dirty ? t("worktreeBar.commitFirst") : undefined}
              onClick={() => setDialog(true)}
            >
              <GitMerge size={13} strokeWidth={1.75} aria-hidden />
              {t("worktreeBar.merge", { base })}
            </Button>
          )}
        </span>
      </div>
      {error !== null && <div className="form-error">{error}</div>}
      {notice !== null && <div className={styles.note}>{notice}</div>}
      <MergeDialog
        threadId={threadId}
        worktree={worktree}
        open={dialog}
        onOpenChange={setDialog}
        onDone={(message) => {
          setNotice(message);
          refresh();
        }}
      />
    </div>
  );
}
