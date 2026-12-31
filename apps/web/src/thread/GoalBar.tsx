import type { Run } from "@zulv/contracts";
import { Target } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./GoalBar.module.css";

/**
 * 输入框上方的当前目标。暂停时的按钮发的就是 `/goal` 命令;进行中要停下用输入框的停止按钮,
 * 它会顺带停掉目标。
 */
export function GoalBar({
  goal,
  disabled,
  onCommand,
}: {
  readonly goal: NonNullable<Run["goal"]>;
  readonly disabled: boolean;
  readonly onCommand: (command: "/goal resume" | "/goal clear") => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.root}>
      <Target size={14} strokeWidth={1.75} aria-hidden />
      <span className={styles.status}>{t(`goal.${goal.status}`)}</span>
      <span className={styles.objective} title={goal.objective}>
        {goal.objective}
      </span>
      {goal.status === "paused" && (
        <>
          <Button size="xs" disabled={disabled} onClick={() => onCommand("/goal resume")}>
            {t("goal.resume")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onCommand("/goal clear")}
          >
            {t("goal.clear")}
          </Button>
        </>
      )}
    </div>
  );
}
