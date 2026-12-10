import type { AgentInfo, AgentVersionEntry } from "@zulv/contracts";
import { AlertCircle, PackageCheck, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { useAgents } from "./agents.ts";
import { sortVersionEntries, versionVerdict } from "./agentVersions.ts";
import styles from "./AgentVersionsDialog.module.css";
interface AgentVersionsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}
interface Loaded {
  readonly versions: ReadonlyArray<AgentVersionEntry>;
  readonly checkedAt: number;
}
function VersionRow({
  entry,
  agent,
}: {
  readonly entry: AgentVersionEntry;
  readonly agent: AgentInfo | undefined;
}) {
  const { t } = useTranslation();
  const verdict = versionVerdict(entry, agent?.installed ?? true);
  const badge = {
    latest: t("agentVersions.statusLatest"),
    outdated: t("agentVersions.statusOutdated"),
    unknown: t("agentVersions.statusUnknown"),
    failed: t("agentVersions.statusFailed"),
    "not-installed": t("agentVersions.notInstalled"),
  }[verdict.kind];
  const tone = {
    latest: "success",
    outdated: "warning",
    unknown: "neutral",
    failed: "danger",
    "not-installed": "neutral",
  }[verdict.kind];
  let note: string | null = null;
  if (verdict.kind === "failed") note = entry.message ?? t("agentVersions.loadError");
  else if (verdict.kind === "unknown")
    note =
      entry.source === undefined ? t("agentVersions.noSource") : t("agentVersions.notComparable");
  const iconAgent = agent ?? { id: entry.agentId, name: entry.agentId, command: [entry.agentId] };
  const source =
    entry.source === "npm"
      ? t("agentVersions.sourceNpm")
      : entry.source === "registry"
        ? t("agentVersions.sourceRegistry")
        : undefined;
  return (
    <article className={styles.row} data-agent-id={entry.agentId} data-verdict={verdict.kind}>
      <div className={styles.rowMain}>
        <div className={styles.identity}>
          <ProviderIcon agent={iconAgent} size="lg" />
          <span className={styles.name}>{agent?.name ?? entry.agentId}</span>
        </div>
        <div className={styles.versions} title={source}>
          <span className={styles.versionLabel}>{t("agentVersions.current")}</span>
          <span className={styles.versionValue} data-empty={entry.current === null}>
            {entry.current ?? "—"}
          </span>
          <span className={styles.versionLabel}>{t("agentVersions.latest")}</span>
          <span className={styles.versionValue} data-empty={entry.latest === null}>
            {entry.latest ?? "—"}
          </span>
        </div>
        <span className={styles.badge} data-tone={tone}>
          {badge}
        </span>
      </div>
      {note !== null && (
        <p className={styles.note} data-tone={verdict.kind === "failed" ? "danger" : undefined}>
          {note}
        </p>
      )}
    </article>
  );
}
/** 各 Provider 当前版本和最新版本的弹窗(侧栏底部的入口)。 */
export function AgentVersionsDialog({ open, onOpenChange }: AgentVersionsDialogProps) {
  const { t } = useTranslation();
  const { formatTime } = useDateTimeFormat();
  const agentList = useAgents();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const load = useCallback(
    async (refresh: boolean) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      try {
        const result = await connection.request("getAgentVersions", { refresh });
        if (seq !== requestSeq.current) return;
        setLoaded({ versions: result.versions, checkedAt: result.checkedAt });
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(err instanceof Error ? err.message : t("agentVersions.loadError"));
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [t],
  );
  useEffect(() => {
    if (!open) return;
    void load(false);
  }, [open, load]);
  const agents = new Map((agentList?.agents ?? []).map((agent) => [agent.id, agent]));
  const entries = loaded === null ? [] : sortVersionEntries(loaded.versions, agents);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agentVersions.title")}
      variant="settings"
    >
      <div className={styles.root} data-agent-versions>
        <header className={styles.header}>
          <h2 className={styles.title}>{t("agentVersions.title")}</h2>
          <div className={styles.headerActions}>
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              aria-label={t("agentVersions.refresh")}
              onClick={() => void load(true)}
            >
              <RefreshCw
                size={14}
                strokeWidth={1.75}
                className={loading ? styles.spinning : undefined}
                aria-hidden
              />
              {loading ? t("agentVersions.refreshing") : t("agentVersions.refresh")}
            </Button>
            <DialogClose>
              <Button variant="ghost" icon aria-label={t("common.close")}>
                <X size={16} strokeWidth={1.75} aria-hidden />
              </Button>
            </DialogClose>
          </div>
        </header>
        <div className={styles.body}>
          {error !== null && loaded === null && (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon} data-tone="danger" aria-hidden>
                <AlertCircle size={20} strokeWidth={1.6} aria-hidden />
              </span>
              <p className={styles.emptyText}>{error}</p>
            </div>
          )}
          {error !== null && loaded !== null && (
            <p className={styles.note} data-tone="danger">
              {error}
            </p>
          )}
          {error === null && loaded === null && (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon} aria-hidden>
                <RefreshCw size={20} strokeWidth={1.6} className={styles.spinning} aria-hidden />
              </span>
              <p className={styles.emptyText}>{t("common.loading")}</p>
            </div>
          )}
          {loaded !== null && entries.length === 0 && (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon} aria-hidden>
                <PackageCheck size={20} strokeWidth={1.6} aria-hidden />
              </span>
              <p className={styles.emptyText}>{t("agentVersions.empty")}</p>
            </div>
          )}
          {entries.length > 0 && (
            <div className={styles.list}>
              {entries.map((entry) => (
                <VersionRow key={entry.agentId} entry={entry} agent={agents.get(entry.agentId)} />
              ))}
            </div>
          )}
          {loaded !== null && entries.length > 0 && (
            <>
              <p className={styles.footnote}>{t("agentVersions.footnote")}</p>
              <p className={styles.footnote}>
                {t("agentVersions.updatedAt", { time: formatTime(loaded.checkedAt) })}
              </p>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
