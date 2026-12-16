import type { WorktreeSetupSnapshot, WorktreeSetupStage } from "@zulv/contracts";
import { Check, ChevronRight, CircleAlert, LoaderCircle, Minus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { useWorktreeSetup } from "./useWorktreeSetup.ts";
import styles from "./WorktreeSetupCard.module.css";

interface WorktreeSetupCardProps {
  readonly snapshot: WorktreeSetupSnapshot;
  /** 重新复制文件并跑创建后命令;不给就没有按钮(只读连接)。 */
  readonly onRetry: (() => void) | undefined;
  readonly onDismiss: () => void;
  readonly retryError: string | null;
  readonly retrying: boolean;
}

export function WorktreeSetupCard({
  threadId,
  busy,
  canWrite,
}: {
  threadId: string;
  busy: boolean;
  canWrite: boolean;
}) {
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { snapshot, refresh, dismiss } = useWorktreeSetup(threadId, true, busy || retrying);
  if (!snapshot) return null;
  const retry = async () => {
    setRetrying(true);
    setError(null);
    try {
      await connection.request("rerunWorktreeSetup", { threadId });
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setRetrying(false);
      refresh();
    }
  };
  return (
    <SetupDetails
      key={snapshot.startedAt}
      snapshot={snapshot}
      retrying={retrying}
      retryError={error}
      onRetry={canWrite ? () => void retry() : undefined}
      onDismiss={dismiss}
    />
  );
}

const ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;

function seconds(from: string, to: number): number {
  return Math.max(0, Math.floor((to - Date.parse(from)) / 1000));
}

function duration(total: number): string {
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`;
}

function StageIcon({ status }: { readonly status: WorktreeSetupStage["status"] }) {
  switch (status) {
    case "done":
      return <Check {...ICON} />;
    case "running":
      return <LoaderCircle {...ICON} className={styles.spin} />;
    case "failed":
      return <X {...ICON} />;
    case "skipped":
      return <Minus {...ICON} />;
    case "pending":
      return <span className={styles.dot} aria-hidden />;
  }
}

/** worktree 的创建进度:建 worktree、复制文件、创建后命令各一行,运行中带计时和命令输出的末尾,失败留着原因。 */
function SetupDetails({
  snapshot,
  onRetry,
  onDismiss,
  retryError,
  retrying,
}: WorktreeSetupCardProps) {
  const { t } = useTranslation();
  const running = snapshot.phase === "running";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const setupFailed = snapshot.stages.some((stage) => stage.status === "failed");
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? setupFailed;
  const active = snapshot.stages.find((stage) => stage.status === "running");
  const title =
    running && active
      ? t(`worktreeSetup.stage.${active.id}`)
      : running
        ? t("worktreeSetup.running")
        : snapshot.phase === "failed"
          ? t("worktreeSetup.failed")
          : setupFailed
            ? t("worktreeSetup.doneWithFailure")
            : t("worktreeSetup.done");
  const shown = snapshot.stages.filter((stage) => stage.status !== "skipped");
  return (
    <div className={styles.root} data-phase={snapshot.phase} data-warn={setupFailed || undefined}>
      <div className={styles.head}>
        <button
          type="button"
          className={styles.toggle}
          aria-label={title}
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
        >
          <ChevronRight {...ICON} />
          {running ? (
            <LoaderCircle {...ICON} className={styles.spin} />
          ) : snapshot.phase === "failed" || setupFailed ? (
            <CircleAlert {...ICON} />
          ) : (
            <Check {...ICON} />
          )}
          <span className={styles.title} role="status">
            {title}
          </span>
          {running && (
            <span className={styles.time}>{duration(seconds(snapshot.startedAt, now))}</span>
          )}
        </button>
        {!running && snapshot.phase !== "failed" && setupFailed && onRetry !== undefined && (
          <Button size="xs" variant="ghost" disabled={retrying} onClick={onRetry}>
            {t("worktreeSetup.retry")}
          </Button>
        )}
        {!running && (
          <Button
            size="xs"
            variant="ghost"
            icon
            aria-label={t("worktreeSetup.dismiss")}
            onClick={onDismiss}
          >
            <X {...ICON} />
          </Button>
        )}
      </div>
      {retryError && <div className="form-error">{retryError}</div>}
      {open && shown.length > 0 && (
        <ul className={styles.stages}>
          {shown.map((stage) => (
            <li key={stage.id} className={styles.stage} data-status={stage.status}>
              <StageIcon status={stage.status} />
              <span>{t(`worktreeSetup.stage.${stage.id}`)}</span>
              {stage.startedAt !== undefined && (
                <span className={styles.time}>
                  {duration(
                    seconds(
                      stage.startedAt,
                      stage.endedAt === undefined ? now : Date.parse(stage.endedAt),
                    ),
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && snapshot.output !== undefined && snapshot.output !== "" && (
        <pre className={styles.output}>{snapshot.output}</pre>
      )}
    </div>
  );
}
