import type { OldToolDetails, RestoreSummary, ToolDetailAge } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Alert } from "../ui/Alert.tsx";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./StoragePage.module.css";
import { formatSize } from "./storageView.ts";

const AGES: ReadonlyArray<ToolDetailAge> = [7, 30, 90, 180];

/** 清掉旧的已收纳对话里的工具调用详情:先说清有多少,点两下才做。 */
export function ToolDetailCleanup({ onDone }: { readonly onDone: () => void }) {
  const { t } = useTranslation();
  const [days, setDays] = useState<ToolDetailAge>(30);
  const [found, setFound] = useState<OldToolDetails | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    setFound(null);
    connection.request("getOldToolDetails", { days }).then(
      (next) => !cancelled && setFound(next),
      (reason: unknown) => !cancelled && setError(errorText(reason)),
    );
    return () => {
      cancelled = true;
    };
  }, [days]);

  useEffect(load, [load]);

  const clear = async () => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const cleared = await connection.request("clearToolDetails", { days });
      setNotice(
        t("storage.toolDetails.done", {
          threads: cleared.threads,
          size: formatSize(cleared.bytes),
        }),
      );
      load();
      onDone();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title={t("storage.toolDetails.section")}>
      <SettingsRow
        title={t("storage.toolDetails.title")}
        description={t("storage.toolDetails.description")}
        control={
          <Select
            label={t("storage.toolDetails.age")}
            value={String(days)}
            disabled={busy}
            options={AGES.map((age) => ({
              value: String(age),
              label: t("storage.toolDetails.olderThan", { days: age }),
            }))}
            onChange={(value) => {
              setConfirming(false);
              setNotice(null);
              setDays(Number(value) as ToolDetailAge);
            }}
          />
        }
      >
        {error !== null && <Alert tone="danger" title={error} />}
        <div className={styles.actionLine}>
          <span className={styles.status} role="status">
            {notice ??
              (found === null
                ? t("storage.calculating")
                : found.threads === 0
                  ? t("storage.toolDetails.none")
                  : t("storage.toolDetails.found", {
                      threads: found.threads,
                      size: formatSize(found.bytes),
                    }))}
          </span>
          <Button
            size="sm"
            variant={confirming ? "danger" : "outline"}
            disabled={busy || found === null || found.threads === 0}
            onBlur={() => setConfirming(false)}
            onClick={() => (confirming ? void clear() : setConfirming(true))}
          >
            {busy
              ? t("storage.cleaning")
              : confirming
                ? t("storage.toolDetails.confirm")
                : t("storage.toolDetails.clear")}
          </Button>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}

interface BackupProps {
  readonly defaultDirectory: string;
  readonly pendingRestore: RestoreSummary | null;
  readonly onDone: () => void;
}

/** 导出和导入备份。路径是服务端那台电脑上的(和添加插件一样)。 */
export function BackupSection({ defaultDirectory, pendingRestore, onDone }: BackupProps) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const [directory, setDirectory] = useState(defaultDirectory);
  const [file, setFile] = useState("");
  const [working, setWorking] = useState<"export" | "restore" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const [error, setError] = useState<{ row: "export" | "restore"; text: string } | null>(null);

  const run = async (row: "export" | "restore", action: () => Promise<void>) => {
    setWorking(row);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError({ row, text: errorText(reason) });
    } finally {
      setWorking(null);
    }
  };

  const exportNow = () =>
    run("export", async () => {
      setExported(null);
      const result = await connection.request("exportBackup", { directory });
      setExported(
        t("storage.backup.exported", { path: result.path, size: formatSize(result.bytes) }),
      );
    });

  const restore = () => {
    setConfirming(false);
    return run("restore", async () => {
      await connection.request("stageRestore", { path: file });
      setFile("");
      onDone();
    });
  };

  const cancel = () =>
    run("restore", async () => {
      await connection.request("cancelRestore");
      onDone();
    });

  return (
    <SettingsSection title={t("storage.backup.section")}>
      <SettingsRow
        title={t("storage.backup.exportTitle")}
        description={t("storage.backup.exportDescription")}
      >
        <div className={styles.actionLine}>
          <input
            className={styles.input}
            aria-label={t("storage.backup.directory")}
            value={directory}
            spellCheck={false}
            onChange={(event) => setDirectory(event.target.value)}
          />
          <Button
            size="sm"
            disabled={working !== null || directory.trim() === ""}
            onClick={() => void exportNow()}
          >
            {working === "export" ? t("storage.backup.exporting") : t("storage.backup.export")}
          </Button>
        </div>
        {exported !== null && (
          <div className={`${styles.status} ${styles.path} selectable`} role="status">
            {exported}
          </div>
        )}
        {error?.row === "export" && <Alert tone="danger" title={error.text} />}
      </SettingsRow>
      <SettingsRow
        title={t("storage.backup.restoreTitle")}
        description={t("storage.backup.restoreDescription")}
      >
        {pendingRestore !== null ? (
          <div className={styles.actionLine}>
            <span className={styles.status} role="status">
              {t("storage.backup.pending", {
                time: formatDateTime(pendingRestore.createdAt),
                threads: pendingRestore.threads,
              })}
            </span>
            <Button size="sm" disabled={working !== null} onClick={() => void cancel()}>
              {t("storage.backup.cancel")}
            </Button>
          </div>
        ) : (
          <div className={styles.actionLine}>
            <input
              className={styles.input}
              aria-label={t("storage.backup.file")}
              placeholder={t("storage.backup.filePlaceholder")}
              value={file}
              spellCheck={false}
              onChange={(event) => {
                setFile(event.target.value);
                setConfirming(false);
              }}
            />
            <Button
              size="sm"
              variant={confirming ? "danger" : "outline"}
              disabled={working !== null || file.trim() === ""}
              onBlur={() => setConfirming(false)}
              onClick={() => (confirming ? void restore() : setConfirming(true))}
            >
              {working === "restore"
                ? t("storage.backup.reading")
                : confirming
                  ? t("storage.backup.confirm")
                  : t("storage.backup.restore")}
            </Button>
          </div>
        )}
        {error?.row === "restore" && <Alert tone="danger" title={error.text} />}
      </SettingsRow>
    </SettingsSection>
  );
}
