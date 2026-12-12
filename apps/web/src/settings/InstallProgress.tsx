import type { AgentInstallProgress } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import styles from "./InstallProgress.module.css";

/** 字节数写成人看的大小(MB 为主,不随语言变)。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** 0–1 的完成比例;不知道总大小(或不是下载阶段)是 null,界面画成不定长的进度条。 */
export function progressFraction(progress: AgentInstallProgress): number | null {
  if (progress.phase === "extracting") return 1;
  if (progress.phase !== "downloading" || progress.total === undefined || progress.total <= 0)
    return null;
  return Math.min(1, Math.max(0, progress.received / progress.total));
}

/** 安装进度条:下载时带已收字节(和总大小),其余阶段只有文字和不定长的条。 */
export function InstallProgress({ progress }: { readonly progress: AgentInstallProgress }) {
  const { t } = useTranslation();
  const fraction = progressFraction(progress);
  const detail =
    progress.phase !== "downloading"
      ? ""
      : progress.total === undefined
        ? formatBytes(progress.received)
        : `${formatBytes(progress.received)} / ${formatBytes(progress.total)}`;
  return (
    <span className={styles.root} data-install-progress={progress.phase}>
      <span className={styles.label}>
        <span>{t(`agents.install.progress.${progress.phase}`)}</span>
        {detail !== "" && <span className={styles.detail}>{detail}</span>}
      </span>
      <span
        className={styles.track}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}
        data-indeterminate={fraction === null || undefined}
      >
        <span
          className={styles.bar}
          style={fraction === null ? undefined : { width: `${fraction * 100}%` }}
        />
      </span>
    </span>
  );
}
