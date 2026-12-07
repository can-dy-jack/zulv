import { Check, Copy } from "lucide-react";
import styles from "./CopyIcon.module.css";
import { IconSwap } from "./Motion.tsx";

/** 复制按钮里的图标:复制成功后切成成功色的对勾(带切换动画)。 */
export function CopyIcon({ copied, size }: { readonly copied: boolean; readonly size: number }) {
  return (
    <IconSwap id={copied ? "copied" : "copy"}>
      {copied ? (
        <Check size={size} strokeWidth={1.75} className={styles.done} aria-hidden />
      ) : (
        <Copy size={size} strokeWidth={1.75} aria-hidden />
      )}
    </IconSwap>
  );
}
