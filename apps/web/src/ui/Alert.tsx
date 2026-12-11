import { Info, OctagonAlert, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./Alert.module.css";

type AlertTone = "info" | "warning" | "danger";

interface AlertProps {
  /** 语气:info 中性,warning 警示色,danger 危险色(出错了)。 */
  readonly tone?: AlertTone;
  readonly title: string;
  readonly description?: ReactNode;
  /** 右侧的操作(通常是一个 Button)。 */
  readonly action?: ReactNode;
}

const ICONS = { info: Info, warning: TriangleAlert, danger: OctagonAlert } as const;

/** 页面里醒目的提示条:图标 + 标题 + 说明,右侧可带一个操作。 */
export function Alert({ tone = "info", title, description, action }: AlertProps) {
  const Icon = ICONS[tone];
  return (
    <div className={styles.root} data-tone={tone} role={tone === "danger" ? "alert" : "status"}>
      <Icon className={styles.icon} size={16} strokeWidth={1.75} aria-hidden />
      <div className={styles.text}>
        <div className={styles.title}>{title}</div>
        {description !== undefined && <div className={styles.description}>{description}</div>}
      </div>
      {Boolean(action) && <div className={styles.action}>{action}</div>}
    </div>
  );
}
