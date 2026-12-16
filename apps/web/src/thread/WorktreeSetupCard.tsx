import type { WorktreeSetupSnapshot, WorktreeSetupStage } from "@zulv/contracts";
import { Check, CircleAlert, LoaderCircle, Minus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./WorktreeSetupCard.module.css";

interface WorktreeSetupCardProps {
  readonly snapshot: WorktreeSetupSnapshot;
  /** 重新复制文件并跑创建后命令;不给就没有按钮(只读连接)。 */
  readonly onRetry: (() => void) | undefined;
  readonly onDismiss: () => void;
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
export function WorktreeSetupCard({ snapshot, onRetry, onDismiss }: WorktreeSetupCardProps) {
  const { t } = useTranslation();
  const running = snapshot.phase === "running";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const setupFailed = snapshot.stages.some((stage) => stage.status === "failed");
  const title = running
    ? t("worktreeSetup.running")
    : snapshot.phase === "failed"
      ? t("worktreeSetup.failed")
      : setupFailed
        ? t("worktreeSetup.doneWithFailure")
        : t("worktreeSetup.done");
  const shown = snapshot.stages.filter((stage) => stage.status !== "skipped");
  return (
    <div
      className={styles.root}
      data-phase={snapshot.phase}
      data-warn={setupFailed || undefined}
      role="status"
    >
      <div className={styles.head}>
        {running ? (
          <LoaderCircle {...ICON} className={styles.spin} />
        ) : snapshot.phase === "failed" || setupFailed ? (
          <CircleAlert {...ICON} />
        ) : (
          <Check {...ICON} />
        )}
        <span className={styles.title}>{title}</span>
        {running && (
          <span className={styles.time}>{duration(seconds(snapshot.startedAt, now))}</span>
        )}
        <span className={styles.spacer} />
        {!running && setupFailed && onRetry !== undefined && (
          <Button size="xs" variant="outline" onClick={onRetry}>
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
      {shown.length > 0 && (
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
      {snapshot.output !== undefined && snapshot.output !== "" && (
        <pre className={styles.output}>{snapshot.output}</pre>
      )}
    </div>
  );
}
