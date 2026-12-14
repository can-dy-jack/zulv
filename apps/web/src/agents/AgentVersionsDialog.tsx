import type { AgentInfo, AgentVersionEntry } from "@zulv/contracts";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpCircle,
  CircleCheck,
  PackageCheck,
  RefreshCw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { loadAgentVersions, upgradeAgent, useAgentVersions, useAgents } from "./agents.ts";
import {
  agentLineOutdated,
  canUpgradeVersionEntry,
  filterVersionEntries,
  sortVersionEntries,
  summarizeVersions,
  VERSION_FILTERS,
  versionVerdict,
  type VersionFilter,
} from "./agentVersions.ts";
import styles from "./AgentVersionsDialog.module.css";
interface AgentVersionsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}
type Tone = "success" | "warning" | "danger" | "neutral";
function VersionRow({
  entry,
  agent,
  upgrading,
  upgradeError,
  onUpgrade,
}: {
  readonly entry: AgentVersionEntry;
  readonly agent: AgentInfo | undefined;
  readonly upgrading: boolean;
  readonly upgradeError: string | undefined;
  readonly onUpgrade: () => void;
}) {
  const { t } = useTranslation();
  const verdict = versionVerdict(entry, agent);
  const badge = {
    latest: t("agentVersions.statusLatest"),
    outdated: t("agentVersions.statusOutdated"),
    unknown: t("agentVersions.statusUnknown"),
    failed: t("agentVersions.statusFailed"),
    "not-installed": t("agentVersions.notInstalled"),
    disabled: t("agentVersions.statusDisabled"),
  }[verdict.kind];
  const tone: Tone = {
    latest: "success",
    outdated: "warning",
    unknown: "neutral",
    failed: "danger",
    "not-installed": "neutral",
    disabled: "neutral",
  }[verdict.kind] as Tone;
  const source =
    entry.source === "npm"
      ? t("agentVersions.sourceNpm")
      : entry.source === "registry"
        ? t("agentVersions.sourceRegistry")
        : undefined;
  const isUpgrading = upgrading || agent?.setup?.installing === true;
  const showUpgrade = isUpgrading || canUpgradeVersionEntry(entry, agent);
  // 名字下面那一行:升级报错优先,其次能说明状态的原因,最后是来源
  let note: string | undefined;
  if (upgradeError !== undefined) note = upgradeError;
  else if (verdict.kind === "failed") note = entry.message ?? t("agentVersions.loadError");
  else if (verdict.kind === "not-installed") note = t("agentVersions.notInstalledHint");
  else if (verdict.kind === "disabled") note = t("agentVersions.disabledHint");
  else if (verdict.kind === "unknown")
    note =
      entry.source === undefined
        ? t("agentVersions.noSource")
        : entry.current === null
          ? t("agentVersions.noCurrent")
          : t("agentVersions.notComparable");
  else note = source;
  const noteDanger = upgradeError !== undefined || verdict.kind === "failed";
  const iconAgent = agent ?? { id: entry.agentId, name: entry.agentId, command: [entry.agentId] };
  return (
    <article
      className={styles.row}
      data-agent-id={entry.agentId}
      data-verdict={verdict.kind}
      data-dimmed={verdict.kind === "not-installed" || verdict.kind === "disabled"}
    >
      <ProviderIcon agent={iconAgent} size="lg" />
      <div className={styles.identity}>
        <span className={styles.nameLine}>
          <span className={styles.name}>{agent?.name ?? entry.agentId}</span>
          {agent?.origin !== undefined && (
            <span
              className={styles.origin}
              data-origin={agent.origin}
              title={t(`agentVersions.origin.${agent.origin}Hint`)}
            >
              {t(`agentVersions.origin.${agent.origin}`)}
            </span>
          )}
        </span>
        <span className={styles.note} data-tone={noteDanger ? "danger" : undefined} title={note}>
          {note}
        </span>
      </div>
      <div className={styles.versions} data-labeled={entry.adapter !== undefined}>
        <VersionPair
          label={entry.adapter === undefined ? undefined : t("agentVersions.agentVersion")}
          current={entry.currentLabel ?? entry.current}
          latest={entry.latest}
          outdated={agentLineOutdated(entry)}
          title={`${t("agentVersions.current")} → ${t("agentVersions.latest")}`}
        />
        {entry.adapter !== undefined && (
          <VersionPair
            label={t("agentVersions.adapterVersion")}
            current={entry.adapter.current}
            latest={entry.adapter.latest}
            outdated={entry.adapter.status === "outdated"}
            secondary
            title={[entry.adapter.package, entry.adapter.message].filter(Boolean).join(" · ")}
          />
        )}
      </div>
      {showUpgrade ? (
        <Button
          size="xs"
          variant="primary"
          className={styles.upgradeButton}
          disabled={isUpgrading}
          data-agent-upgrade={entry.agentId}
          onClick={onUpgrade}
        >
          {isUpgrading ? (
            <RefreshCw size={12} strokeWidth={1.75} className={styles.spinning} aria-hidden />
          ) : (
            <ArrowUpCircle size={12} strokeWidth={1.75} aria-hidden />
          )}
          {isUpgrading ? t("agentVersions.upgrading") : t("agentVersions.upgrade")}
        </Button>
      ) : (
        <span className={styles.badge} data-tone={tone}>
          <span className={styles.dot} aria-hidden />
          {badge}
        </span>
      )}
    </article>
  );
}
/** 一行 `当前 → 最新`;有适配器时前面带标签,两行的数字对齐。 */
function VersionPair({
  label,
  current,
  latest,
  outdated,
  secondary = false,
  title,
}: {
  readonly label: string | undefined;
  readonly current: string | null;
  readonly latest: string | null;
  readonly outdated: boolean;
  readonly secondary?: boolean;
  readonly title: string;
}) {
  return (
    <span className={styles.pair} data-secondary={secondary} data-outdated={outdated} title={title}>
      {label !== undefined && <span className={styles.pairLabel}>{label}</span>}
      <span className={styles.current} data-empty={current === null}>
        {current ?? "–"}
      </span>
      <ArrowRight size={12} strokeWidth={1.75} className={styles.arrow} aria-hidden />
      <span className={styles.next} data-empty={latest === null}>
        {latest ?? "–"}
      </span>
    </span>
  );
}
function LegendItem({
  tone,
  label,
  count,
}: {
  readonly tone: "success" | "neutral" | "danger" | "faint";
  readonly label: string;
  readonly count: number;
}) {
  return (
    <li className={styles.legendItem} data-tone={tone}>
      <span className={styles.dot} aria-hidden />
      <span className={styles.legendLabel}>{label}</span>
      <span className={styles.legendCount}>{count}</span>
    </li>
  );
}
/** 各 Provider 当前版本和最新版本的弹窗(侧栏底部的入口)。 */
export function AgentVersionsDialog({ open, onOpenChange }: AgentVersionsDialogProps) {
  const { t } = useTranslation();
  const { formatTime } = useDateTimeFormat();
  const agentList = useAgents();
  const loaded = useAgentVersions();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<VersionFilter>("all");
  const [upgradingIds, setUpgradingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [upgradeErrors, setUpgradeErrors] = useState<Readonly<Record<string, string>>>({});
  const requestSeq = useRef(0);
  const load = useCallback(
    async (refresh: boolean) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      try {
        await loadAgentVersions(refresh);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(err instanceof Error ? err.message : t("agentVersions.loadError"));
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [t],
  );
  const handleUpgrade = useCallback(
    async (agentId: string) => {
      setUpgradeErrors((prev) => {
        if (!(agentId in prev)) return prev;
        const { [agentId]: _, ...rest } = prev;
        return rest;
      });
      setUpgradingIds((prev) => new Set(prev).add(agentId));
      try {
        await upgradeAgent(agentId);
        await load(false);
      } catch (err) {
        setUpgradeErrors((prev) => ({
          ...prev,
          [agentId]: t("agentVersions.upgradeFailed", { detail: errorText(err) }),
        }));
      } finally {
        setUpgradingIds((prev) => {
          const next = new Set(prev);
          next.delete(agentId);
          return next;
        });
      }
    },
    [load, t],
  );
  useEffect(() => {
    if (!open) return;
    setFilter("all");
    setUpgradeErrors({});
    void load(false);
  }, [open, load]);
  const agents = useMemo(
    () => new Map((agentList?.agents ?? []).map((agent) => [agent.id, agent])),
    [agentList],
  );
  const entries = useMemo(
    () => (loaded === null ? [] : sortVersionEntries(loaded.versions, agents)),
    [loaded, agents],
  );
  const summary = useMemo(() => summarizeVersions(entries, agents), [entries, agents]);
  const visible = useMemo(
    () => filterVersionEntries(entries, agents, filter),
    [entries, agents, filter],
  );
  const filterLabels: Record<VersionFilter, string> = {
    all: t("agentVersions.filterAll"),
    outdated: t("agentVersions.statusOutdated"),
    latest: t("agentVersions.statusLatest"),
    issues: t("agentVersions.filterIssues"),
  };
  const filterCounts: Record<VersionFilter, number> = {
    all: summary.total,
    outdated: summary.outdated,
    latest: summary.latest,
    issues: summary.issues,
  };
  const hasEntries = loaded !== null && entries.length > 0;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agentVersions.title")}
      variant="panel"
    >
      <div className={styles.root} data-agent-versions>
        <header className={styles.header}>
          <h2 className={styles.title}>{t("agentVersions.title")}</h2>
          <div className={styles.headerActions}>
            <Button
              variant="outline"
              size="sm"
              disabled={loading}
              data-agent-versions-refresh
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
        {hasEntries && (
          <div className={styles.toolbar}>
            <SegmentedControl
              className={styles.filters}
              label={t("agentVersions.filterLabel")}
              value={filter}
              onChange={setFilter}
              options={VERSION_FILTERS.map((value) => ({
                value,
                label: (
                  <span
                    className={styles.filterLabel}
                    data-attention={value === "outdated" && summary.outdated > 0}
                  >
                    {filterLabels[value]}
                    <span className={styles.filterCount} data-zero={filterCounts[value] === 0}>
                      {filterCounts[value]}
                    </span>
                  </span>
                ),
              }))}
            />
            <span className={styles.checkedAt}>
              {t("agentVersions.lastChecked", { time: formatTime(loaded.checkedAt) })}
            </span>
          </div>
        )}
        {hasEntries ? (
          <div className={styles.content}>
            <aside className={styles.aside}>
              <section className={styles.overview}>
                <h3 className={styles.asideTitle}>{t("agentVersions.overview")}</h3>
                {summary.outdated > 0 ? (
                  <p className={styles.headline}>
                    <strong className={styles.headlineCount}>{summary.outdated}</strong>
                    <span>{t("agentVersions.outdatedSummary", { count: summary.outdated })}</span>
                  </p>
                ) : (
                  <p className={styles.headline} data-calm>
                    <CircleCheck size={18} strokeWidth={1.75} aria-hidden />
                    <span>{t("agentVersions.nothingToUpdate")}</span>
                  </p>
                )}
              </section>
              <ul className={styles.legend}>
                <LegendItem
                  tone="success"
                  label={t("agentVersions.statusLatest")}
                  count={summary.latest}
                />
                {summary.unknown > 0 && (
                  <LegendItem
                    tone="neutral"
                    label={t("agentVersions.statusUnknown")}
                    count={summary.unknown}
                  />
                )}
                {summary.failed > 0 && (
                  <LegendItem
                    tone="danger"
                    label={t("agentVersions.statusFailed")}
                    count={summary.failed}
                  />
                )}
                {summary.disabled > 0 && (
                  <LegendItem
                    tone="faint"
                    label={t("agentVersions.statusDisabled")}
                    count={summary.disabled}
                  />
                )}
                {summary.notInstalled > 0 && (
                  <LegendItem
                    tone="faint"
                    label={t("agentVersions.notInstalled")}
                    count={summary.notInstalled}
                  />
                )}
              </ul>
              <section className={styles.aboutSection}>
                <h3 className={styles.asideTitle}>{t("agentVersions.noteTitle")}</h3>
                <p className={styles.about}>{t("agentVersions.footnote")}</p>
              </section>
            </aside>
            <div className={styles.list} data-agent-versions-list>
              {visible.length === 0 ? (
                <p className={styles.emptyInline}>{t("agentVersions.emptyFilter")}</p>
              ) : (
                visible.map((entry) => (
                  <VersionRow
                    key={entry.agentId}
                    entry={entry}
                    agent={agents.get(entry.agentId)}
                    upgrading={upgradingIds.has(entry.agentId)}
                    upgradeError={upgradeErrors[entry.agentId]}
                    onUpgrade={() => void handleUpgrade(entry.agentId)}
                  />
                ))
              )}
            </div>
          </div>
        ) : (
          <div className={styles.state}>
            {error !== null && loaded === null && (
              <>
                <span className={styles.stateIcon} data-tone="danger" aria-hidden>
                  <AlertCircle size={20} strokeWidth={1.6} aria-hidden />
                </span>
                <p className={styles.stateText}>{error}</p>
              </>
            )}
            {error === null && loaded === null && (
              <>
                <span className={styles.stateIcon} aria-hidden>
                  <RefreshCw size={20} strokeWidth={1.6} className={styles.spinning} aria-hidden />
                </span>
                <p className={styles.stateText}>{t("common.loading")}</p>
              </>
            )}
            {loaded !== null && (
              <>
                <span className={styles.stateIcon} aria-hidden>
                  <PackageCheck size={20} strokeWidth={1.6} aria-hidden />
                </span>
                <p className={styles.stateText}>{t("agentVersions.empty")}</p>
              </>
            )}
          </div>
        )}
        {hasEntries && (
          <footer className={styles.footer}>
            <span>{t("agentVersions.totalCount", { count: summary.total })}</span>
            {error !== null ? (
              <span className={styles.footerError}>{error}</span>
            ) : (
              filter !== "all" && (
                <span>{t("agentVersions.shownCount", { count: visible.length })}</span>
              )
            )}
          </footer>
        )}
      </div>
    </Dialog>
  );
}
