import { X } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./Composer.module.css";

/** 底栏里开着的模式(计划、目标):图标本身就是关闭按钮,悬停或键盘聚焦时变成 ×。 */
export function ModeChip({
  icon,
  label,
  closeLabel,
  disabled,
  onClose,
  name,
}: {
  /** 图标要带上 `styles.modeChipIcon`,悬停时才会让位给 ×。 */
  readonly icon: ReactNode;
  readonly label: string;
  readonly closeLabel: string;
  readonly disabled: boolean;
  readonly onClose: () => void;
  readonly name: "plan" | "goal";
}) {
  return (
    <span className={styles.modeChip} data-mode-chip={name}>
      <button
        type="button"
        className={styles.modeChipClose}
        disabled={disabled}
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onClose}
      >
        {icon}
        <X size={14} strokeWidth={2} className={styles.modeChipX} aria-hidden />
      </button>
      <span className={styles.modeChipLabel}>{label}</span>
    </span>
  );
}
