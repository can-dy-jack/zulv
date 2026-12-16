import type { CheckpointFile } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { RestoreFilesOption, useRestorePreview } from "./RewindDialog.tsx";
import styles from "./RewindBar.module.css";

/** 输入框顶部的"从这条消息重新开始"说明:会丢掉几轮,以及要不要还原文件(默认不还原)。 */
export function RewindBar({
  laterTurns,
  sharedDirectory,
  loadPreview,
  restoreFiles,
  onRestoreFilesChange,
}: {
  readonly laterTurns: number;
  readonly sharedDirectory: boolean;
  readonly loadPreview: () => Promise<ReadonlyArray<CheckpointFile> | null>;
  readonly restoreFiles: boolean;
  readonly onRestoreFilesChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const preview = useRestorePreview(loadPreview, true);
  return (
    <div className={styles.bar}>
      <p className={styles.title}>{t("rewind.banner")}</p>
      {laterTurns > 0 && (
        <p className={styles.hint}>{t("rewind.laterTurns", { count: laterTurns })}</p>
      )}
      <RestoreFilesOption
        preview={preview}
        checked={restoreFiles}
        onCheckedChange={onRestoreFilesChange}
        sharedDirectory={sharedDirectory}
      />
    </div>
  );
}
