import type { CheckpointFile } from "@zulv/contracts";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./RewindDialog.module.css";

/** 还原文件会动到的文件:`undefined` 还在查,`null` 不能还原(不是 Git 项目、没有检查点)。 */
export type RestorePreview = ReadonlyArray<CheckpointFile> | null | undefined;

/** 回到某一轮时,勾选"还原文件"会动哪些文件。打开时查一次。 */
export function useRestorePreview(
  load: () => Promise<ReadonlyArray<CheckpointFile> | null>,
  enabled: boolean,
): RestorePreview {
  const [preview, setPreview] = useState<RestorePreview>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setPreview(undefined);
    load().then(
      (files) => live && setPreview(files),
      () => live && setPreview(null),
    );
    return () => {
      live = false;
    };
    // load 每次渲染都是新的函数;只在打开时查
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return preview;
}

/** 有可还原的文件才出现:开关(默认关)+ 可以展开的文件列表;直接在项目目录里工作的线程多一句提醒。 */
export function RestoreFilesOption({
  preview,
  checked,
  onCheckedChange,
  sharedDirectory,
}: {
  readonly preview: RestorePreview;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly sharedDirectory: boolean;
}) {
  const { t } = useTranslation();
  const [showFiles, setShowFiles] = useState(false);
  if (preview === undefined) return <p className={styles.hint}>{t("rewind.checking")}</p>;
  if (preview === null || preview.length === 0) return null;
  const label = t("rewind.restoreFiles", { count: preview.length });
  return (
    <div className={styles.restore}>
      <div className={styles.restoreRow}>
        <Switch size="sm" checked={checked} onCheckedChange={onCheckedChange} aria-label={label} />
        <span className={styles.restoreLabel} onClick={() => onCheckedChange(!checked)}>
          {label}
        </span>
        <Button
          variant="ghost"
          size="xs"
          className={styles.toggleFiles}
          aria-expanded={showFiles}
          onClick={() => setShowFiles(!showFiles)}
        >
          {showFiles ? t("rewind.hideFiles") : t("rewind.showFiles")}
        </Button>
      </div>
      {showFiles && (
        <ul className={styles.files}>
          {preview.map((file) => (
            <li key={file.path} className={styles.file}>
              <span className={styles.path}>{file.path}</span>
              <span className={styles.add}>+{file.additions}</span>
              <span className={styles.del}>−{file.deletions}</span>
            </li>
          ))}
        </ul>
      )}
      {checked && (
        <p className={styles.hint}>
          {sharedDirectory ? t("rewind.sharedDirectory") : t("rewind.restoreHint")}
        </p>
      )}
    </div>
  );
}

/** 重新生成 / 重试的确认:会丢掉之后的几轮,或者有文件可以还原时才弹。 */
export function RewindDialog({
  open,
  onOpenChange,
  kind,
  laterTurns,
  preview,
  sharedDirectory,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kind: "regenerate" | "retry";
  readonly laterTurns: number;
  readonly preview: RestorePreview;
  readonly sharedDirectory: boolean;
  readonly onConfirm: (restoreFiles: boolean) => void;
}) {
  const { t } = useTranslation();
  const [restore, setRestore] = useState(false);
  useEffect(() => {
    if (open) setRestore(false);
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={kind === "retry" ? t("rewind.retryTitle") : t("rewind.regenerateTitle")}
      description={
        laterTurns > 0
          ? `${t("rewind.regenerateDescription")}${t("rewind.laterTurns", { count: laterTurns })}`
          : t("rewind.regenerateDescription")
      }
    >
      <RestoreFilesOption
        preview={preview}
        checked={restore}
        onCheckedChange={setRestore}
        sharedDirectory={sharedDirectory}
      />
      <div className={styles.actions}>
        <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        <Button
          variant="primary"
          disabled={preview === undefined}
          onClick={() => {
            onOpenChange(false);
            onConfirm(restore);
          }}
        >
          {kind === "retry" ? t("timeline.retry") : t("timeline.regenerate")}
        </Button>
      </div>
    </Dialog>
  );
}
