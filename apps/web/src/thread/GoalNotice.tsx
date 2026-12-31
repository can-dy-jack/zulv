import type { TurnItem } from "@zulv/contracts";
import {
  CircleAlert,
  CirclePause,
  CirclePlay,
  CircleX,
  Target,
  type LucideIcon,
} from "lucide-react";
import { itemText } from "../i18n/messages.ts";
import styles from "./GoalNotice.module.css";

/** 时间线上关于目标的提示,按发生了什么换图标。 */
const ICONS: Readonly<Record<string, LucideIcon>> = {
  "run.goalStarted": Target,
  "run.goalResumed": CirclePlay,
  "run.goalPaused": CirclePause,
  "run.goalPausedNamed": CirclePause,
  "run.goalCleared": CircleX,
  "run.goalClearedNamed": CircleX,
  "run.goalStopFailed": CircleAlert,
};

export const isGoalNotice = (item: TurnItem): boolean =>
  item.message !== undefined && ICONS[item.message.key] !== undefined;

export function GoalNotice({ item }: { readonly item: TurnItem }) {
  const Icon = ICONS[item.message?.key ?? ""] ?? Target;
  return (
    <div className={styles.root}>
      <span className={styles.body}>
        <Icon size={13} strokeWidth={1.75} className={styles.icon} aria-hidden />
        <span className={`${styles.text} selectable`}>{itemText(item)}</span>
      </span>
    </div>
  );
}
