import { CirclePause, Target } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./GoalBar.module.css";
import type { ShownGoal } from "./runGoal.ts";

/** 输入框上方的当前目标:进行中可以暂停或取消,暂停时可以继续或取消。 */
export function GoalBar({
  goal,
  disabled,
  busy,
  onPause,
  onResume,
  onCancel,
}: {
  readonly goal: ShownGoal;
  /** 不能操作(只读、Provider 不可用)。 */
  readonly disabled: boolean;
  /** 有回合在跑或排着队:这时不能继续暂停的目标。 */
  readonly busy: boolean;
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.root}>
      {goal.paused ? (
        <CirclePause size={14} strokeWidth={1.75} aria-hidden />
      ) : (
        <Target size={14} strokeWidth={1.75} aria-hidden />
      )}
      <span className={styles.status}>{t(goal.paused ? "goal.paused" : "goal.active")}</span>
      <span className={`${styles.objective} selectable`} title={goal.objective}>
        {goal.objective}
      </span>
      {goal.paused ? (
        <Button size="xs" disabled={disabled || busy} onClick={onResume}>
          {t("goal.resume")}
        </Button>
      ) : (
        <Button size="xs" disabled={disabled} onClick={onPause}>
          {t("goal.pause")}
        </Button>
      )}
      <Button size="xs" variant="ghost" disabled={disabled} onClick={onCancel}>
        {t("goal.cancel")}
      </Button>
    </div>
  );
}
