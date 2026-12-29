import type { RestorePreview } from "@zulv/contracts";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./RewindDialog.module.css";

/** 还原文件的预览:`undefined` 还在查,`null` 不能还原(不是 Git 项目、没有检查点)。 */
export type RestorePreviewState = RestorePreview | null | undefined;

/** 回到某一轮时,勾选"还原文件"会动哪些文件。打开时查一次。 */
export function useRestorePreview(
  load: () => Promise<RestorePreview | null>,
  enabled: boolean,
): RestorePreviewState {
  const [preview, setPreview] = useState<RestorePreviewState>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setPreview(undefined);
    load().then(
      (result) => live && setPreview(result),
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

/** 一行说明,带可以展开的文件列表。 */
function FileList({
  label,
  children,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={styles.restoreRow}>
        {label}
        <Button
          variant="ghost"
          size="xs"
          className={styles.toggleFiles}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? t("rewind.hideFiles") : t("rewind.showFiles")}
        </Button>
      </div>
      {open && <ul className={styles.files}>{children}</ul>}
    </>
  );
}

/** 能还原的文件(开关,默认关)和会跳过的文件(带原因);两者都没有时不出现。 */
export function RestoreFilesOption({
  preview,
  checked,
  onCheckedChange,
}: {
  readonly preview: RestorePreviewState;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  if (preview === undefined) return <p className={styles.hint}>{t("rewind.checking")}</p>;
  if (preview === null) return null;
  const { files, skipped, incomplete, busy } = preview;
  if (files.length === 0 && skipped.length === 0 && !incomplete) return null;
  const label = t("rewind.restoreFiles", { count: files.length });
  return (
    <div className={styles.restore}>
      {files.length > 0 && (
        <FileList
          label={
            <>
              <Switch
                size="sm"
                checked={checked && !busy}
                disabled={busy}
                onCheckedChange={onCheckedChange}
                aria-label={label}
              />
              <span
                className={styles.restoreLabel}
                onClick={() => !busy && onCheckedChange(!checked)}
              >
                {label}
              </span>
            </>
          }
        >
          {files.map((file) => (
            <li key={file.path} className={styles.file}>
              <span className={styles.path}>{file.path}</span>
              <span className={styles.add}>+{file.additions}</span>
              <span className={styles.del}>−{file.deletions}</span>
            </li>
          ))}
        </FileList>
      )}
      {files.length > 0 && (busy || checked) && (
        <p className={styles.hint}>{busy ? t("rewind.directoryBusy") : t("rewind.restoreHint")}</p>
      )}
      {skipped.length > 0 && (
        <FileList
          label={
            <span className={styles.restoreLabelStatic}>
              {t("rewind.skipped", { count: skipped.length })}
            </span>
          }
        >
          {skipped.map((file) => (
            <li key={file.path} className={styles.file}>
              <span className={styles.path}>{file.path}</span>
              <span className={styles.reason}>{t(`rewind.skipReason.${file.reason}`)}</span>
            </li>
          ))}
        </FileList>
      )}
      {incomplete && <p className={styles.hint}>{t("rewind.incomplete")}</p>}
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
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kind: "regenerate" | "retry";
  readonly laterTurns: number;
  readonly preview: RestorePreviewState;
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
      <RestoreFilesOption preview={preview} checked={restore} onCheckedChange={setRestore} />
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
