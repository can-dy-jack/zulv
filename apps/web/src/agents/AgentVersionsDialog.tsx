import type { AgentInfo, AgentVersionEntry, AgentVersionPackage } from "@zulv/contracts";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpCircle,
  ChevronRight,
  CircleCheck,
  Copy,
  Download,
  Info,
  LoaderCircle,
  PackageCheck,
  Plug,
  RefreshCw,
  ShieldCheck,
  SquareTerminal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { useCopied } from "../ui/useCopied.ts";
import {
  loadAgentVersions,
  upgradeAgentPackage,
  upgradeAgentTracked,
  useAgents,
  useAgentVersions,
  useRunningUpgrades,
} from "./agents.ts";
import {
  agentLineOutdated,
  canUpgradeVersionEntry,
  sortVersionEntries,
  splitVerified,
  upgradeCandidates,
  versionVerdict,
  type UpgradeCandidate,
} from "./agentVersions.ts";
import styles from "./AgentVersionsDialog.module.css";

interface AgentVersionsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}
type Tone = "success" | "warning" | "danger" | "neutral";
/** 一次升级的结果,按安装的 key 记(整个 Provider 是 `agent:<id>`)。 */
type Outcome = { readonly kind: "error" | "notice"; readonly text: string };

const ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;

function StatusBadge({ tone, label }: { readonly tone: Tone; readonly label: string }) {
  return (
    <span className={styles.badge} data-tone={tone}>
      <span className={styles.dot} aria-hidden />
      {label}
    </span>
  );
}

function UpgradeButton({
  busy,
  onClick,
  data,
}: {
  readonly busy: boolean;
  readonly onClick: () => void;
  readonly data: Record<string, string>;
}) {
  const { t } = useTranslation();
  return (
    <Button
      size="sm"
      variant="primary"
      className={styles.action}
      disabled={busy}
      onClick={onClick}
      {...data}
    >
      {busy ? <LoaderCircle {...ICON} className={styles.spinning} /> : <ArrowUpCircle {...ICON} />}
      {busy ? t("agentVersions.upgrading") : t("agentVersions.upgrade")}
    </Button>
  );
}

/** `当前 → 最新`,有新版本时最新版本标成警示色。 */
function Versions({
  current,
  latest,
  outdated,
}: {
  readonly current: string | null;
  readonly latest: string | null;
  readonly outdated: boolean;
}) {
  const { t } = useTranslation();
  return (
    <span
      className={styles.versions}
      data-outdated={outdated}
      title={`${t("agentVersions.current")} → ${t("agentVersions.latest")}`}
    >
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

function CommandLine({ label, command }: { readonly label: string; readonly command: string }) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  return (
    <div className={styles.commandLine}>
      <span className={styles.commandLabel}>{label}</span>
      <code className={styles.command} title={command}>
        {command}
      </code>
      <Button
        size="xs"
        variant="ghost"
        icon
        aria-label={copied ? t("agentVersions.copied") : t("agentVersions.copyCommand")}
        title={copied ? t("agentVersions.copied") : t("agentVersions.copyCommand")}
        onClick={() => copy(command)}
      >
        {copied ? <CircleCheck {...ICON} /> : <Copy {...ICON} />}
      </Button>
    </div>
  );
}

/** 一个包一行:是什么、怎么装的、版本、升级按钮或状态;展开显示会跑的命令。 */
function PackageRow({
  item,
  enabled,
  busy,
  outcome,
  onUpgrade,
}: {
  readonly item: AgentVersionPackage;
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly outcome: Outcome | undefined;
  readonly onUpgrade: () => void;
}) {
  const { t } = useTranslation();
  const missing = item.path === null;
  const outdated = item.status === "outdated";
  let state: { tone: Tone; label: string } | null = null;
  if (missing) state = { tone: "neutral", label: t("agentVersions.notInstalled") };
  else if (!enabled) state = { tone: "neutral", label: t("agentVersions.statusDisabled") };
  else if (item.status === "latest")
    state = { tone: "success", label: t("agentVersions.statusLatest") };
  else if (outdated) state = { tone: "warning", label: t("agentVersions.statusOutdated") };
  else if (item.message !== undefined)
    state = { tone: "danger", label: t("agentVersions.statusFailed") };
  else state = { tone: "neutral", label: t("agentVersions.statusUnknown") };
  const showUpgrade = busy || item.canUpgrade;
  const showCommand =
    item.command !== undefined && !missing && (outdated || item.method === "manual");
  const notInUse = item.id === "cli" && !item.inUse;
  const notInUseHint = t("agentVersions.cliNotInUseHint", {
    product: item.product,
    env: item.executableEnv ?? "",
  });
  return (
    <div
      className={styles.packageRow}
      data-package={item.id}
      data-outdated={outdated}
      data-dimmed={missing || !enabled}
    >
      <span className={styles.packageIcon} aria-hidden>
        {item.id === "acp" ? (
          <Plug size={15} strokeWidth={1.75} />
        ) : (
          <SquareTerminal size={15} strokeWidth={1.75} />
        )}
      </span>
      <div className={styles.packageInfo}>
        <span className={styles.packageTitle}>
          <span className={styles.packageName}>
            {t(`agentVersions.package.${item.id}`, { product: item.product })}
          </span>
          {!missing && (
            <span
              className={styles.chip}
              data-method={item.method}
              title={t(`agentVersions.methodHint.${item.method}`)}
            >
              {t(`agentVersions.method.${item.method}`)}
            </span>
          )}
          {item.inUse && !missing && (
            <span className={styles.chip} data-in-use>
              {t("agentVersions.inUse")}
            </span>
          )}
          {notInUse && !missing && (
            <span className={styles.hintIcon} title={notInUseHint}>
              <Info size={13} strokeWidth={1.75} aria-label={notInUseHint} />
            </span>
          )}
        </span>
        <span className={styles.packageMeta}>
          <span className={styles.mono}>{item.package}</span>
          {missing ? (
            <span>{t("agentVersions.missing")}</span>
          ) : (
            <span className={styles.path} title={item.path ?? undefined}>
              {item.path}
            </span>
          )}
        </span>
        {item.bundled !== undefined && (
          <span
            className={styles.bundled}
            title={t("agentVersions.bundledHint", { product: item.product })}
          >
            {t("agentVersions.bundled", { product: item.product, version: item.bundled })}
          </span>
        )}
      </div>
      <Versions current={item.current} latest={item.latest} outdated={outdated} />
      <div className={styles.actionCell}>
        {showUpgrade ? (
          <UpgradeButton
            busy={busy}
            onClick={onUpgrade}
            data={{ "data-package-upgrade": item.id }}
          />
        ) : (
          <StatusBadge tone={state.tone} label={state.label} />
        )}
      </div>
      {(showCommand || outcome !== undefined || item.message !== undefined) && (
        <div className={styles.packageExtra}>
          {showCommand && (
            <CommandLine
              label={
                item.method === "manual"
                  ? t("agentVersions.suggestionLabel")
                  : t("agentVersions.commandLabel")
              }
              command={item.command!}
            />
          )}
          {item.method === "manual" && outdated && (
            <p className={styles.extraNote}>{t("agentVersions.methodHint.manual")}</p>
          )}
          {outcome !== undefined ? (
            <p
              className={styles.extraNote}
              data-tone={outcome.kind === "error" ? "danger" : "success"}
            >
              {outcome.text}
            </p>
          ) : (
            item.message !== undefined && (
              <p className={styles.extraNote} data-tone="danger">
                {item.message}
              </p>
            )
          )}
        </div>
      )}
    </div>
  );
}

function VerifiedCard({
  entry,
  agent,
  busyKeys,
  outcomes,
  onUpgrade,
}: {
  readonly entry: AgentVersionEntry;
  readonly agent: AgentInfo | undefined;
  readonly busyKeys: ReadonlySet<string>;
  readonly outcomes: Readonly<Record<string, Outcome>>;
  readonly onUpgrade: (item: AgentVersionPackage) => void;
}) {
  const { t } = useTranslation();
  const iconAgent = agent ?? { id: entry.agentId, name: entry.agentId, command: [entry.agentId] };
  const enabled = agent?.enabled !== false;
  return (
    <article
      className={styles.card}
      data-agent-id={entry.agentId}
      data-outdated={entry.status === "outdated"}
    >
      <header className={styles.cardHeader}>
        <ProviderIcon agent={iconAgent} size="lg" />
        <span className={styles.name}>{agent?.name ?? entry.agentId}</span>
        {!enabled && <StatusBadge tone="neutral" label={t("agentVersions.statusDisabled")} />}
      </header>
      <div className={styles.packages}>
        {(entry.packages ?? []).map((item) => (
          <PackageRow
            key={item.id}
            item={item}
            enabled={enabled}
            busy={busyKeys.has(item.key) || item.upgrading}
            outcome={outcomes[item.key]}
            onUpgrade={() => onUpgrade(item)}
          />
        ))}
      </div>
    </article>
  );
}

/** 没核对过一键升级的 Provider:只显示版本;zulv 装的那份仍可升级。 */
function UnverifiedRow({
  entry,
  agent,
  busy,
  outcome,
  onUpgrade,
}: {
  readonly entry: AgentVersionEntry;
  readonly agent: AgentInfo | undefined;
  readonly busy: boolean;
  readonly outcome: Outcome | undefined;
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
  const tone = (
    {
      latest: "success",
      outdated: "warning",
      unknown: "neutral",
      failed: "danger",
      "not-installed": "neutral",
      disabled: "neutral",
    } as const
  )[verdict.kind];
  const isUpgrading = busy || agent?.setup?.installing === true;
  const showUpgrade = isUpgrading || canUpgradeVersionEntry(entry, agent);
  let note: string | undefined;
  if (verdict.kind === "failed") note = entry.message ?? t("agentVersions.loadError");
  else if (verdict.kind === "not-installed") note = t("agentVersions.notInstalledHint");
  else if (verdict.kind === "disabled") note = t("agentVersions.disabledHint");
  else if (verdict.kind === "unknown")
    note =
      entry.source === undefined
        ? t("agentVersions.noSource")
        : entry.current === null
          ? t("agentVersions.noCurrent")
          : t("agentVersions.notComparable");
  else
    note =
      entry.source === "npm"
        ? t("agentVersions.sourceNpm")
        : entry.source === "registry"
          ? t("agentVersions.sourceRegistry")
          : undefined;
  if (outcome !== undefined) note = outcome.text;
  const noteTone =
    outcome?.kind === "error" || (outcome === undefined && verdict.kind === "failed")
      ? "danger"
      : outcome?.kind === "notice"
        ? "success"
        : undefined;
  const iconAgent = agent ?? { id: entry.agentId, name: entry.agentId, command: [entry.agentId] };
  return (
    <div
      className={styles.row}
      data-agent-id={entry.agentId}
      data-verdict={verdict.kind}
      data-dimmed={verdict.kind === "not-installed" || verdict.kind === "disabled"}
    >
      <ProviderIcon agent={iconAgent} size="md" />
      <div className={styles.rowInfo}>
        <span className={styles.rowTitle}>
          <span className={styles.rowName}>{agent?.name ?? entry.agentId}</span>
          {agent?.origin !== undefined && (
            <span
              className={styles.chip}
              data-origin={agent.origin}
              title={t(`agentVersions.origin.${agent.origin}Hint`)}
            >
              {t(`agentVersions.origin.${agent.origin}`)}
            </span>
          )}
        </span>
        {note !== undefined && (
          <span className={styles.rowNote} data-tone={noteTone} title={note}>
            {note}
          </span>
        )}
      </div>
      <div className={styles.rowVersions}>
        {entry.adapter !== undefined && (
          <span className={styles.rowVersionLabel}>{t("agentVersions.agentVersion")}</span>
        )}
        <Versions
          current={entry.currentLabel ?? entry.current}
          latest={entry.latest}
          outdated={agentLineOutdated(entry)}
        />
        {entry.adapter !== undefined && (
          <>
            <span className={styles.rowVersionLabel} title={entry.adapter.package}>
              {t("agentVersions.adapterVersion")}
            </span>
            <Versions
              current={entry.adapter.current}
              latest={entry.adapter.latest}
              outdated={entry.adapter.status === "outdated"}
            />
          </>
        )}
      </div>
      <div className={styles.actionCell}>
        {showUpgrade ? (
          <UpgradeButton
            busy={isUpgrading}
            onClick={onUpgrade}
            data={{ "data-agent-upgrade": entry.agentId }}
          />
        ) : (
          <StatusBadge tone={tone} label={badge} />
        )}
      </div>
    </div>
  );
}

/** 各 Provider 当前版本和最新版本的弹窗(侧栏底部靠右的入口)。 */
export function AgentVersionsDialog({ open, onOpenChange }: AgentVersionsDialogProps) {
  const { t } = useTranslation();
  const { formatTime } = useDateTimeFormat();
  const agentList = useAgents();
  const loaded = useAgentVersions();
  const running = useRunningUpgrades();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [unverifiedOpen, setUnverifiedOpen] = useState(false);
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
  useEffect(() => {
    if (!open) return;
    setOutcomes({});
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
  const { verified, unverified } = useMemo(() => splitVerified(entries), [entries]);
  const candidates = useMemo(() => upgradeCandidates(loaded, agents), [loaded, agents]);
  const verifiedCandidates = candidates.filter((item) => item.packageId !== null);
  const unverifiedOutdated = unverified.filter(
    (entry) => versionVerdict(entry, agents.get(entry.agentId)).kind === "outdated",
  ).length;
  const busyKeys = useMemo(() => new Set(running.keys()), [running]);

  const settle = useCallback((key: string, outcome: Outcome | null) => {
    setOutcomes((prev) => {
      const { [key]: _, ...rest } = prev;
      return outcome === null ? rest : { ...rest, [key]: outcome };
    });
  }, []);
  const runUpgrade = useCallback(
    async (candidate: UpgradeCandidate) => {
      settle(candidate.key, null);
      try {
        const result =
          candidate.packageId === null
            ? await upgradeAgentTracked(candidate.agentId)
            : await upgradeAgentPackage(candidate.agentId, candidate.packageId, candidate.key);
        settle(candidate.key, {
          kind: "notice",
          text: result.upgraded
            ? t("agentVersions.upgraded", { version: result.version ?? "" })
            : t("agentVersions.alreadyLatest", { version: result.version ?? "" }),
        });
      } catch (err) {
        settle(candidate.key, {
          kind: "error",
          text: t("agentVersions.upgradeFailed", { detail: errorText(err) }),
        });
      }
    },
    [settle, t],
  );
  const upgradeAll = () => {
    for (const candidate of verifiedCandidates) void runUpgrade(candidate);
  };

  const hasEntries = loaded !== null && entries.length > 0;
  const anyBusy = verifiedCandidates.some((item) => busyKeys.has(item.key));
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agentVersions.title")}
      variant="sheet"
    >
      <div className={styles.root} data-agent-versions>
        <header className={styles.header}>
          <span className={styles.headerIcon} aria-hidden>
            <Download size={16} strokeWidth={1.75} />
          </span>
          <div className={styles.heading}>
            <h2 className={styles.title}>{t("agentVersions.title")}</h2>
            {hasEntries && (
              <p className={styles.subtitle}>
                <span data-attention={candidates.length > 0}>
                  {candidates.length > 0
                    ? t("agentVersions.summaryUpgradable", { count: candidates.length })
                    : t("agentVersions.summaryCalm")}
                </span>
                <span aria-hidden>·</span>
                <span>
                  {t("agentVersions.lastChecked", { time: formatTime(loaded.checkedAt) })}
                </span>
              </p>
            )}
          </div>
          <div className={styles.headerActions}>
            <Button
              variant="outline"
              size="sm"
              disabled={loading}
              data-agent-versions-refresh
              onClick={() => void load(true)}
            >
              <RefreshCw {...ICON} className={loading ? styles.spinning : undefined} />
              {loading ? t("agentVersions.refreshing") : t("agentVersions.refresh")}
            </Button>
            <DialogClose>
              <Button variant="ghost" icon aria-label={t("common.close")}>
                <X size={16} strokeWidth={1.75} aria-hidden />
              </Button>
            </DialogClose>
          </div>
        </header>
        {error !== null && hasEntries && <p className={styles.banner}>{error}</p>}
        {hasEntries ? (
          <div className={styles.scroll} data-agent-versions-list>
            <div className={styles.column}>
              {verified.length > 0 && (
                <section className={styles.section} data-section="verified">
                  <div className={styles.sectionHeader}>
                    <div className={styles.sectionHeading}>
                      <h3 className={styles.sectionTitle}>
                        {t("agentVersions.verifiedTitle")}
                        <span className={styles.verifiedBadge}>
                          <ShieldCheck size={12} strokeWidth={2} aria-hidden />
                          {t("agentVersions.verifiedBadge")}
                        </span>
                      </h3>
                      <p className={styles.sectionHint}>{t("agentVersions.verifiedHint")}</p>
                    </div>
                    {verifiedCandidates.length > 1 && (
                      <Button size="sm" variant="outline" disabled={anyBusy} onClick={upgradeAll}>
                        <ArrowUpCircle {...ICON} />
                        {t("agentVersions.upgradeAll")}
                      </Button>
                    )}
                  </div>
                  {verified.map((entry) => (
                    <VerifiedCard
                      key={entry.agentId}
                      entry={entry}
                      agent={agents.get(entry.agentId)}
                      busyKeys={busyKeys}
                      outcomes={outcomes}
                      onUpgrade={(item) =>
                        void runUpgrade({
                          key: item.key,
                          agentId: entry.agentId,
                          packageId: item.id,
                        })
                      }
                    />
                  ))}
                </section>
              )}
              {unverified.length > 0 && (
                <section
                  className={styles.section}
                  data-section="unverified"
                  data-open={unverifiedOpen}
                >
                  <button
                    type="button"
                    className={styles.disclosure}
                    aria-expanded={unverifiedOpen}
                    onClick={() => setUnverifiedOpen((value) => !value)}
                  >
                    <ChevronRight
                      size={14}
                      strokeWidth={2}
                      className={styles.chevron}
                      aria-hidden
                    />
                    <span className={styles.sectionTitle}>
                      {t("agentVersions.unverifiedTitle")}
                    </span>
                    <span className={styles.count}>{unverified.length}</span>
                    {unverifiedOutdated > 0 && (
                      <span className={styles.outdatedCount}>
                        {t("agentVersions.unverifiedOutdated", { count: unverifiedOutdated })}
                      </span>
                    )}
                  </button>
                  {unverifiedOpen && (
                    <>
                      <p className={styles.sectionHint}>{t("agentVersions.unverifiedHint")}</p>
                      <div className={styles.rows}>
                        {unverified.map((entry) => {
                          const key = `agent:${entry.agentId}`;
                          return (
                            <UnverifiedRow
                              key={entry.agentId}
                              entry={entry}
                              agent={agents.get(entry.agentId)}
                              busy={busyKeys.has(key)}
                              outcome={outcomes[key]}
                              onUpgrade={() =>
                                void runUpgrade({ key, agentId: entry.agentId, packageId: null })
                              }
                            />
                          );
                        })}
                      </div>
                    </>
                  )}
                </section>
              )}
            </div>
          </div>
        ) : (
          <div className={styles.state}>
            {error !== null && loaded === null && (
              <>
                <span className={styles.stateIcon} data-tone="danger" aria-hidden>
                  <AlertCircle size={20} strokeWidth={1.6} />
                </span>
                <p className={styles.stateText}>{error}</p>
              </>
            )}
            {error === null && loaded === null && (
              <>
                <span className={styles.stateIcon} aria-hidden>
                  <LoaderCircle size={20} strokeWidth={1.6} className={styles.spinning} />
                </span>
                <p className={styles.stateText}>{t("common.loading")}</p>
              </>
            )}
            {loaded !== null && (
              <>
                <span className={styles.stateIcon} aria-hidden>
                  <PackageCheck size={20} strokeWidth={1.6} />
                </span>
                <p className={styles.stateText}>{t("agentVersions.empty")}</p>
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
