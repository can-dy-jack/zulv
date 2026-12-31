import type { StorageCategory, StorageCleanupAction, StorageReport } from "@zulv/contracts";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { Alert } from "../ui/Alert.tsx";
import { Button } from "../ui/Button.tsx";
import { openSettings, type SettingsPageId } from "./openSettings.ts";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import { BackupSection, ToolDetailCleanup } from "./StorageData.tsx";
import styles from "./StoragePage.module.css";
import { cleanableBytes, formatSize, storageSegments } from "./storageView.ts";

/** 有自己管理页面的类别:那里能一个个删。 */
const MANAGE_PAGES: Partial<Record<StorageCategory["id"], SettingsPageId>> = {
  tools: "agents",
  worktrees: "worktrees",
  plugins: "plugins",
};

/** 这两类的明细名是固定代号,要翻译;其余是版本号、文件名,原样显示。 */
const TRANSLATED_DETAILS: ReadonlyArray<StorageCategory["id"]> = ["database", "caches"];

/** 设置 → 存储空间:zulv 在服务端那台电脑上占了什么,以及能放心清掉的部分。 */
export function StoragePage() {
  const { t } = useTranslation();
  const connected = useConnectionStatus() === "open";
  const [report, setReport] = useState<StorageReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState<StorageCleanupAction | null>(null);
  const [cleaning, setCleaning] = useState<StorageCleanupAction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  const refresh = useCallback(() => {
    if (!connected) return;
    const current = ++sequence.current;
    setLoading(true);
    connection.request("getStorageReport").then(
      (next) => {
        if (current !== sequence.current) return;
        setReport(next);
        setLoading(false);
      },
      (reason: unknown) => {
        if (current !== sequence.current) return;
        setError(errorText(reason));
        setLoading(false);
      },
    );
  }, [connected]);

  useEffect(refresh, [refresh]);

  const clean = async (action: StorageCleanupAction) => {
    setConfirming(null);
    setError(null);
    setNotice(null);
    setCleaning(action);
    try {
      const { freedBytes } = await connection.request("cleanupStorage", { action });
      setNotice(t("storage.freed", { size: formatSize(freedBytes) }));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setCleaning(null);
      refresh();
    }
  };

  const segments = report === null ? [] : storageSegments(report.categories, report.totalBytes);
  const colorOf = new Map(segments.map((segment) => [segment.id, segment.color]));

  return (
    <div className={styles.page}>
      {error !== null && <Alert tone="danger" title={error} />}
      <SettingsSection>
        <SettingsRow
          title={
            report === null
              ? t("storage.calculating")
              : t("storage.total", { size: formatSize(report.totalBytes) })
          }
          description={
            report === null ? undefined : (
              <>
                {t("storage.cleanable", { size: formatSize(cleanableBytes(report.categories)) })}
                {report.home !== null && <div className={styles.path}>{report.home}</div>}
              </>
            )
          }
          control={
            <Button size="sm" disabled={loading || cleaning !== null} onClick={refresh}>
              <RefreshCw size={14} strokeWidth={1.75} aria-hidden />
              {loading ? t("storage.calculating") : t("storage.refresh")}
            </Button>
          }
        >
          {report !== null && (
            <div className={styles.bar} aria-hidden>
              {segments.map((segment) => (
                <span
                  key={segment.id}
                  className={styles.segment}
                  style={{ width: `${segment.percent}%`, background: segment.color }}
                />
              ))}
            </div>
          )}
          {notice !== null && (
            <div className={styles.status} role="status">
              {notice}
            </div>
          )}
        </SettingsRow>
      </SettingsSection>

      {report !== null && (
        <SettingsSection title={t("storage.breakdown")}>
          {report.categories.map((category) => {
            const cleanup = category.cleanup;
            const page = MANAGE_PAGES[category.id];
            return (
              <SettingsRow
                key={category.id}
                title={t(`storage.category.${category.id}.title`)}
                description={t(`storage.category.${category.id}.description`)}
                control={
                  <span className={styles.value}>
                    <span
                      className={styles.dot}
                      style={{ background: colorOf.get(category.id) }}
                      aria-hidden
                    />
                    <span className={styles.size}>
                      {category.bytes === null ? t("storage.unknown") : formatSize(category.bytes)}
                    </span>
                    {cleanup !== undefined && (
                      <Button
                        size="xs"
                        variant={confirming === cleanup.action ? "danger" : "outline"}
                        disabled={cleaning !== null}
                        onBlur={() => setConfirming(null)}
                        onClick={() =>
                          confirming === cleanup.action
                            ? void clean(cleanup.action)
                            : setConfirming(cleanup.action)
                        }
                      >
                        {cleaning === cleanup.action
                          ? t("storage.cleaning")
                          : confirming === cleanup.action
                            ? t("storage.confirm")
                            : t(`storage.action.${cleanup.action}`, {
                                size: formatSize(cleanup.bytes),
                              })}
                      </Button>
                    )}
                  </span>
                }
              >
                {category.details.length > 0 || page !== undefined ? (
                  <>
                    {category.details.length > 0 && (
                      <details className={styles.details}>
                        <summary>{t("storage.details")}</summary>
                        <ul className={styles.list}>
                          {category.details.map((detail) => (
                            <li key={detail.name} className={styles.item}>
                              <span className={styles.itemName}>
                                {TRANSLATED_DETAILS.includes(category.id)
                                  ? t(`storage.part.${detail.name}` as "storage.part.free")
                                  : detail.name}
                                {detail.stale === true && (
                                  <span className={styles.stale}>{t("storage.stale")}</span>
                                )}
                              </span>
                              <span className={styles.size}>
                                {detail.bytes === null
                                  ? t("storage.unknown")
                                  : formatSize(detail.bytes)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {page !== undefined && (
                      <Button
                        className={styles.link}
                        size="xs"
                        variant="ghost"
                        onClick={() => openSettings(page)}
                      >
                        {t("storage.manage", { page: t(`settings.pages.${page}`) })}
                      </Button>
                    )}
                  </>
                ) : undefined}
              </SettingsRow>
            );
          })}
        </SettingsSection>
      )}

      {report !== null && (
        <>
          <ToolDetailCleanup onDone={refresh} />
          <BackupSection
            defaultDirectory={report.backupDirectory}
            pendingRestore={report.pendingRestore}
            onDone={refresh}
          />
        </>
      )}
    </div>
  );
}
