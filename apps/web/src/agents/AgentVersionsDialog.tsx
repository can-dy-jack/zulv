import type { AgentInfo, AgentVersionEntry, AgentVersionPackage } from "@zulv/contracts";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpCircle,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Copy,
  Download,
  FolderOpen,
  Info,
  Layers,
  LoaderCircle,
  PackageCheck,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  SquareTerminal,
  Terminal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Alert } from "../ui/Alert.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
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
  formatDisplayPath,
  groupSharedVerified,
  matchesVersionFilter,
  matchesVersionQuery,
  sortVersionEntries,
  splitVerified,
  upgradeCandidates,
  versionFilterCounts,
  versionVerdict,
  type UpgradeCandidate,
  type VerifiedGroup,
  type VersionFilter,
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
      {tone === "success" ? (
        <Check size={12} strokeWidth={2.2} aria-hidden />
      ) : (
        <span className={styles.dot} aria-hidden />
      )}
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

/**
 * 版本展示:已是最新(current === latest)只显示一个干净的等宽版本号,
 * 有更新或两边不同时显示 `当前 → 最新` 对比,让真正可升级的条目一眼跳出来。
 */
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
  const same = !outdated && current !== null && latest !== null && current === latest;
  const single = same || (latest === null && !outdated);
  if (single) {
    const content = (
      <span className={styles.versionSingle} data-empty={current === null}>
        {current ?? "—"}
      </span>
    );
    if (same) {
      return (
        <Tooltip
          side="top"
          trigger={content}
        >{`${t("agentVersions.current")}: ${current} · ${t("agentVersions.latest")}: ${latest}`}</Tooltip>
      );
    }
    return content;
  }
  return (
    <Tooltip
      side="top"
      trigger={
        <span className={styles.versions} data-outdated={outdated}>
          <span className={styles.current} data-empty={current === null}>
            {current ?? "—"}
          </span>
          <ArrowRight size={11} strokeWidth={2} className={styles.arrow} aria-hidden />
          <span className={styles.next} data-empty={latest === null}>
            {latest ?? "—"}
          </span>
        </span>
      }
    >
      {`${t("agentVersions.current")} → ${t("agentVersions.latest")}`}
    </Tooltip>
  );
}

function DetailRow({
  icon,
  label,
  value,
  copyLabel,
}: {
  readonly icon: "path" | "command";
  readonly label: string;
  readonly value: string;
  readonly copyLabel: string;
}) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  const tip = copied ? t("agentVersions.copied") : copyLabel;
  return (
    <div className={styles.detailRow}>
      <span className={styles.detailLabel}>
        {icon === "path" ? (
          <FolderOpen size={12} strokeWidth={1.75} aria-hidden />
        ) : (
          <Terminal size={12} strokeWidth={1.75} aria-hidden />
        )}
        {label}
      </span>
      <code className={`${styles.detailCode} selectable`} title={value}>
        {value}
      </code>
      <Tooltip
        side="top"
        trigger={
          <Button size="xs" variant="ghost" icon aria-label={tip} onClick={() => copy(value)}>
            {copied ? <CircleCheck {...ICON} /> : <Copy {...ICON} />}
          </Button>
        }
      >
        {tip}
      </Tooltip>
    </div>
  );
}

function SharedInstancesPill({
  primaryName,
  sharedWith,
}: {
  readonly primaryName: string;
  readonly sharedWith: VerifiedGroup["sharedWith"];
}) {
  const { t } = useTranslation();
  if (sharedWith.length === 0) return null;
  const label =
    sharedWith.length === 1
      ? t("agentVersions.sharedWithSingle", { name: sharedWith[0]!.name })
      : t("agentVersions.sharedWithMany", { count: sharedWith.length + 1 });
  const names = [primaryName, ...sharedWith.map((item) => item.name)].join("、");
  return (
    <Tooltip
      side="top"
      trigger={
        <span className={styles.sharedChip}>
          <Layers size={11} strokeWidth={1.8} aria-hidden />
          {label}
        </span>
      }
    >
      {t("agentVersions.sharedWithHint", { names })}
    </Tooltip>
  );
}

function OutcomeBanner({
  outcome,
  errorMessage,
}: {
  readonly outcome: Outcome | undefined;
  readonly errorMessage?: string | undefined;
}) {
  if (outcome === undefined && errorMessage === undefined) return null;
  const tone = outcome !== undefined ? (outcome.kind === "error" ? "danger" : "success") : "danger";
  const text = outcome !== undefined ? outcome.text : errorMessage!;
  return (
    <div
      className={styles.outcomeBanner}
      data-tone={tone}
      role={tone === "danger" ? "alert" : "status"}
    >
      {tone === "success" ? (
        <CircleCheck size={13} strokeWidth={1.9} className={styles.outcomeIcon} aria-hidden />
      ) : (
        <AlertCircle size={13} strokeWidth={1.9} className={styles.outcomeIcon} aria-hidden />
      )}
      <span className={`${styles.outcomeText} selectable`}>{text}</span>
    </div>
  );
}

interface PackageRowProps {
  readonly item: AgentVersionPackage;
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly outcome: Outcome | undefined;
  readonly onUpgrade: () => void;
  /** 单包 Provider 直接用品牌图标与名称合并成一行,不再重复画卡片头。 */
  readonly solo?: {
    readonly agentId: string;
    readonly iconAgent: Pick<AgentInfo, "id" | "name" | "command"> & { readonly icon?: string };
    readonly name: string;
    readonly sharedWith: VerifiedGroup["sharedWith"];
  };
}

function PackageRow({ item, enabled, busy, outcome, onUpgrade, solo }: PackageRowProps) {
  const { t } = useTranslation();
  const missing = item.path === null;
  const outdated = item.status === "outdated";
  const autoOpen =
    !missing &&
    ((item.method === "manual" && outdated && item.command !== undefined) ||
      (outcome?.kind === "error" && item.command !== undefined));
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? autoOpen;

  let state: { tone: Tone; label: string };
  if (missing) state = { tone: "neutral", label: t("agentVersions.notInstalled") };
  else if (!enabled) state = { tone: "neutral", label: t("agentVersions.statusDisabled") };
  else if (item.status === "latest")
    state = { tone: "success", label: t("agentVersions.statusLatest") };
  else if (outdated) state = { tone: "warning", label: t("agentVersions.statusOutdated") };
  else if (item.message !== undefined)
    state = { tone: "danger", label: t("agentVersions.statusFailed") };
  else state = { tone: "neutral", label: t("agentVersions.statusUnknown") };

  const showUpgrade = busy || item.canUpgrade;
  const hasDetails = !missing && (item.path !== null || item.command !== undefined);
  const notInUse = solo === undefined && item.id === "cli" && !item.inUse;
  const notInUseHint = t("agentVersions.cliNotInUseHint", {
    product: item.product,
    env: item.executableEnv ?? "",
  });
  const displayPath = item.path === null ? null : formatDisplayPath(item.path);
  const detailTip = expanded ? t("agentVersions.hideDetails") : t("agentVersions.showDetails");

  return (
    <div
      className={styles.packageRow}
      data-package={item.id}
      data-solo={solo !== undefined || undefined}
      data-agent-id={solo?.agentId}
      data-outdated={outdated}
      data-dimmed={missing || !enabled}
      data-expanded={expanded || undefined}
    >
      <span className={solo !== undefined ? styles.soloIcon : styles.packageIcon} aria-hidden>
        {solo !== undefined ? (
          <ProviderIcon agent={solo.iconAgent} size="md" />
        ) : item.id === "acp" ? (
          <Plug size={14} strokeWidth={1.75} />
        ) : (
          <SquareTerminal size={14} strokeWidth={1.75} />
        )}
      </span>

      <div className={styles.packageInfo}>
        <div className={styles.packageTitle}>
          <span className={styles.packageName}>
            {solo !== undefined
              ? solo.name
              : t(`agentVersions.package.${item.id}`, { product: item.product })}
          </span>
          {!missing && (
            <Tooltip
              side="top"
              trigger={
                <span className={styles.chip} data-method={item.method}>
                  {t(`agentVersions.method.${item.method}`)}
                </span>
              }
            >
              {t(`agentVersions.methodHint.${item.method}`)}
            </Tooltip>
          )}
          {solo === undefined && item.inUse && !missing && (
            <span className={styles.chip} data-in-use>
              {t("agentVersions.inUse")}
            </span>
          )}
          {notInUse && !missing && (
            <Tooltip
              side="top"
              trigger={
                <span className={styles.hintIcon} tabIndex={0} aria-label={notInUseHint}>
                  <Info size={13} strokeWidth={1.75} aria-hidden />
                </span>
              }
            >
              {notInUseHint}
            </Tooltip>
          )}
          {solo !== undefined && (
            <SharedInstancesPill primaryName={solo.name} sharedWith={solo.sharedWith} />
          )}
        </div>

        <div className={styles.packageMeta}>
          <span className={styles.mono}>{item.package}</span>
          {missing ? (
            <>
              <span className={styles.metaSep} aria-hidden>
                ·
              </span>
              <span>{t("agentVersions.missing")}</span>
            </>
          ) : (
            displayPath !== null && (
              <>
                <span className={styles.metaSep} aria-hidden>
                  ·
                </span>
                <Tooltip
                  side="bottom"
                  align="start"
                  trigger={<span className={styles.path}>{displayPath}</span>}
                >
                  <span className={styles.monoTooltip}>{item.path}</span>
                </Tooltip>
              </>
            )
          )}
          {item.bundled !== undefined && (
            <>
              <span className={styles.metaSep} aria-hidden>
                ·
              </span>
              <Tooltip
                side="bottom"
                trigger={
                  <span className={styles.bundled}>
                    {t("agentVersions.bundled", { product: item.product, version: item.bundled })}
                  </span>
                }
              >
                {t("agentVersions.bundledHint", { product: item.product })}
              </Tooltip>
            </>
          )}
        </div>
      </div>

      <div className={styles.versionCell}>
        <Versions current={item.current} latest={item.latest} outdated={outdated} />
      </div>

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

      <div className={styles.expandCell}>
        {hasDetails && (
          <Tooltip
            side="top"
            trigger={
              <button
                type="button"
                className={styles.expandBtn}
                aria-expanded={expanded}
                aria-label={detailTip}
                onClick={() => setUserExpanded((prev) => !(prev ?? autoOpen))}
              >
                <ChevronDown
                  size={14}
                  strokeWidth={1.9}
                  className={styles.expandIcon}
                  aria-hidden
                />
              </button>
            }
          >
            {detailTip}
          </Tooltip>
        )}
      </div>

      {(outcome !== undefined || item.message !== undefined || expanded) && (
        <div className={styles.packageExtra}>
          <OutcomeBanner
            outcome={outcome}
            errorMessage={outcome === undefined ? item.message : undefined}
          />
          {expanded && hasDetails && (
            <div className={styles.detailsDrawer}>
              {item.path !== null && (
                <DetailRow
                  icon="path"
                  label={t("agentVersions.pathLabel")}
                  value={item.path}
                  copyLabel={t("agentVersions.copyPath")}
                />
              )}
              {item.command !== undefined && (
                <DetailRow
                  icon="command"
                  label={
                    item.method === "manual"
                      ? t("agentVersions.suggestionLabel")
                      : t("agentVersions.commandLabel")
                  }
                  value={item.command}
                  copyLabel={t("agentVersions.copyCommand")}
                />
              )}
              {item.method === "manual" && (
                <p className={styles.extraNote}>{t("agentVersions.methodHint.manual")}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MultiPackageCard({
  group,
  agent,
  busyKeys,
  outcomes,
  onUpgrade,
}: {
  readonly group: VerifiedGroup;
  readonly agent: AgentInfo | undefined;
  readonly busyKeys: ReadonlySet<string>;
  readonly outcomes: Readonly<Record<string, Outcome>>;
  readonly onUpgrade: (item: AgentVersionPackage) => void;
}) {
  const { t } = useTranslation();
  const { entry, sharedWith } = group;
  const name = agent?.name ?? entry.agentId;
  const iconAgent = agent ?? { id: entry.agentId, name, command: [entry.agentId] };
  const enabled = agent?.enabled !== false;
  const packages = entry.packages ?? [];
  const outdatedCount = enabled ? packages.filter((item) => item.status === "outdated").length : 0;

  return (
    <article
      className={styles.card}
      data-agent-id={entry.agentId}
      data-outdated={outdatedCount > 0}
    >
      <header className={styles.cardHeader}>
        <ProviderIcon agent={iconAgent} size="md" />
        <span className={styles.name}>{name}</span>
        <SharedInstancesPill primaryName={name} sharedWith={sharedWith} />
        <span className={styles.cardHeaderEnd}>
          {!enabled ? (
            <StatusBadge tone="neutral" label={t("agentVersions.statusDisabled")} />
          ) : outdatedCount > 0 ? (
            <span className={styles.outdatedCount}>
              {t("agentVersions.unverifiedOutdated", { count: outdatedCount })}
            </span>
          ) : null}
        </span>
      </header>
      <div className={styles.packages}>
        {packages.map((item) => (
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
  if (verdict.kind === "not-installed") note = t("agentVersions.notInstalledHint");
  else if (verdict.kind === "disabled") note = t("agentVersions.disabledHint");
  else if (verdict.kind === "unknown")
    note =
      entry.source === undefined
        ? t("agentVersions.noSource")
        : entry.current === null
          ? t("agentVersions.noCurrent")
          : t("agentVersions.notComparable");
  else if (verdict.kind !== "failed")
    note =
      entry.source === "npm"
        ? t("agentVersions.sourceNpm")
        : entry.source === "registry"
          ? t("agentVersions.sourceRegistry")
          : undefined;

  const failedMessage =
    outcome === undefined && verdict.kind === "failed"
      ? (entry.message ?? t("agentVersions.loadError"))
      : undefined;

  const iconAgent = agent ?? { id: entry.agentId, name: entry.agentId, command: [entry.agentId] };
  return (
    <div
      className={styles.row}
      data-agent-id={entry.agentId}
      data-verdict={verdict.kind}
      data-dimmed={verdict.kind === "not-installed" || verdict.kind === "disabled"}
    >
      <span className={styles.soloIcon} aria-hidden>
        <ProviderIcon agent={iconAgent} size="md" />
      </span>
      <div className={styles.rowInfo}>
        <span className={styles.rowTitle}>
          <span className={styles.rowName}>{agent?.name ?? entry.agentId}</span>
          {agent?.origin !== undefined && (
            <Tooltip
              side="top"
              trigger={
                <span className={styles.chip} data-origin={agent.origin}>
                  {t(`agentVersions.origin.${agent.origin}`)}
                </span>
              }
            >
              {t(`agentVersions.origin.${agent.origin}Hint`)}
            </Tooltip>
          )}
        </span>
        {note !== undefined && (
          <span className={styles.rowNote} title={note}>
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
      {(outcome !== undefined || failedMessage !== undefined) && (
        <div className={styles.rowExtra}>
          <OutcomeBanner outcome={outcome} errorMessage={failedMessage} />
        </div>
      )}
    </div>
  );
}

/** 将连续的单包已验证条目合并进同一张分隔列表,多包条目保持独立分组卡片,严格保留原有排序。 */
type VerifiedBlock =
  | { readonly kind: "multi"; readonly group: VerifiedGroup }
  | { readonly kind: "solo-run"; readonly groups: ReadonlyArray<VerifiedGroup> };

function buildVerifiedBlocks(groups: ReadonlyArray<VerifiedGroup>): ReadonlyArray<VerifiedBlock> {
  const blocks: VerifiedBlock[] = [];
  let soloRun: VerifiedGroup[] = [];
  const flushSolo = () => {
    if (soloRun.length > 0) {
      blocks.push({ kind: "solo-run", groups: soloRun });
      soloRun = [];
    }
  };
  for (const group of groups) {
    const count = group.entry.packages?.length ?? 0;
    if (count === 1) {
      soloRun.push(group);
    } else {
      flushSolo();
      blocks.push({ kind: "multi", group });
    }
  }
  flushSolo();
  return blocks;
}

function LoadingSkeleton() {
  return (
    <div className={styles.skeletonWrap} aria-busy="true">
      <div className={styles.skeletonBar} />
      <div className={styles.skeletonCard}>
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className={styles.skeletonRow}>
            <div className={styles.skeletonIcon} />
            <div className={styles.skeletonLines}>
              <div className={styles.skeletonLinePrimary} />
              <div className={styles.skeletonLineSecondary} />
            </div>
            <div className={styles.skeletonVersion} />
            <div className={styles.skeletonAction} />
          </div>
        ))}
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
  const [filter, setFilter] = useState<VersionFilter>("all");
  const [query, setQuery] = useState("");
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
    setFilter("all");
    setQuery("");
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
  const verifiedGroups = useMemo(() => groupSharedVerified(verified, agents), [verified, agents]);
  const candidates = useMemo(() => upgradeCandidates(loaded, agents), [loaded, agents]);
  const busyKeys = useMemo(() => {
    const keys = new Set(running.keys());
    for (const entry of loaded?.versions ?? [])
      for (const item of entry.packages ?? []) if (item.upgrading) keys.add(item.key);
    return keys;
  }, [running, loaded]);

  // 正在升级或本轮刚操作过的安装保留在「可更新」视图里,防止升级成功瞬间整行消失
  const stickyKeys = useMemo(() => {
    const keys = new Set(busyKeys);
    for (const key of Object.keys(outcomes)) keys.add(key);
    return keys;
  }, [busyKeys, outcomes]);

  const counts = useMemo(
    () => versionFilterCounts(verifiedGroups, unverified, agents, stickyKeys),
    [verifiedGroups, unverified, agents, stickyKeys],
  );

  // 如果当前筛选的"其他"分类刷新后归零,自动回到全部
  useEffect(() => {
    if (filter === "other" && counts.other === 0) setFilter("all");
  }, [filter, counts.other]);

  const isFiltering = filter !== "all" || query.trim() !== "";

  const visibleVerified = useMemo(
    () =>
      verifiedGroups.filter(
        (group) =>
          matchesVersionFilter(group.entry, agents.get(group.entry.agentId), filter, stickyKeys) &&
          matchesVersionQuery(
            group.entry,
            agents.get(group.entry.agentId),
            query,
            group.sharedWith,
          ),
      ),
    [verifiedGroups, agents, filter, stickyKeys, query],
  );
  const verifiedBlocks = useMemo(() => buildVerifiedBlocks(visibleVerified), [visibleVerified]);

  const visibleUnverified = useMemo(
    () =>
      unverified.filter(
        (entry) =>
          matchesVersionFilter(entry, agents.get(entry.agentId), filter, stickyKeys) &&
          matchesVersionQuery(entry, agents.get(entry.agentId), query),
      ),
    [unverified, agents, filter, stickyKeys, query],
  );

  const unverifiedOutdated = useMemo(
    () =>
      visibleUnverified.filter(
        (entry) => versionVerdict(entry, agents.get(entry.agentId)).kind === "outdated",
      ).length,
    [visibleUnverified, agents],
  );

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

  const remainingCandidates = useMemo(
    () => candidates.filter((item) => !busyKeys.has(item.key)),
    [candidates, busyKeys],
  );
  const upgradeAll = () => {
    for (const candidate of remainingCandidates) void runUpgrade(candidate);
  };

  const hasEntries = loaded !== null && entries.length > 0;
  const busyCount = busyKeys.size;
  const headerTone = busyCount > 0 ? "busy" : candidates.length > 0 ? "attention" : "calm";
  const showUnverifiedBody = isFiltering || unverifiedOpen;

  const filterOptions: ReadonlyArray<{
    readonly id: VersionFilter;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "all", label: t("agentVersions.filterAll"), count: counts.all },
    { id: "outdated", label: t("agentVersions.filterOutdated"), count: counts.outdated },
    { id: "latest", label: t("agentVersions.filterLatest"), count: counts.latest },
    ...(counts.other > 0
      ? [{ id: "other" as const, label: t("agentVersions.filterOther"), count: counts.other }]
      : []),
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agentVersions.title")}
      variant="sheet"
    >
      <div className={styles.root} data-agent-versions>
        <header className={styles.header}>
          <span className={styles.headerIcon} data-tone={headerTone} aria-hidden>
            {busyCount > 0 ? (
              <LoaderCircle size={16} strokeWidth={1.9} className={styles.spinning} />
            ) : (
              <Download size={16} strokeWidth={1.75} />
            )}
          </span>
          <div className={styles.heading}>
            <h2 className={styles.title}>{t("agentVersions.title")}</h2>
            {hasEntries && (
              <p className={styles.subtitle}>
                <span data-attention={busyCount > 0 || candidates.length > 0}>
                  {busyCount > 0
                    ? t("agentVersions.summaryUpgrading", { count: busyCount })
                    : candidates.length > 0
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
            {candidates.length > 1 && (
              <Button
                size="sm"
                variant="primary"
                disabled={remainingCandidates.length === 0}
                onClick={upgradeAll}
              >
                {remainingCandidates.length === 0 ? (
                  <LoaderCircle {...ICON} className={styles.spinning} />
                ) : (
                  <ArrowUpCircle {...ICON} />
                )}
                {remainingCandidates.length === 0
                  ? t("agentVersions.upgrading")
                  : t("agentVersions.upgradeAllCount", { count: remainingCandidates.length })}
              </Button>
            )}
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
          {loading && hasEntries && <div className={styles.refreshBar} aria-hidden />}
        </header>

        {hasEntries && (
          <div className={styles.toolbar}>
            <div
              className={styles.filters}
              role="group"
              aria-label={t("agentVersions.filterLabel")}
            >
              {filterOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={styles.filterPill}
                  aria-pressed={filter === option.id}
                  data-filter={option.id}
                  data-attention={option.id === "outdated" && option.count > 0 ? "true" : undefined}
                  onClick={() => setFilter(option.id)}
                >
                  {option.id === "outdated" && option.count > 0 && (
                    <span className={styles.filterDot} aria-hidden />
                  )}
                  <span>{option.label}</span>
                  <span className={styles.filterNum}>{option.count}</span>
                </button>
              ))}
            </div>
            <div className={styles.searchWrap}>
              <Search size={13} strokeWidth={1.8} className={styles.searchIcon} aria-hidden />
              <input
                type="text"
                className={styles.searchInput}
                value={query}
                placeholder={t("agentVersions.searchPlaceholder")}
                aria-label={t("agentVersions.searchPlaceholder")}
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query !== "") {
                    event.stopPropagation();
                    setQuery("");
                  }
                }}
              />
              {query !== "" && (
                <button
                  type="button"
                  className={styles.clearBtn}
                  aria-label={t("agentVersions.clearSearch")}
                  onClick={() => setQuery("")}
                >
                  <X size={12} strokeWidth={2} aria-hidden />
                </button>
              )}
            </div>
          </div>
        )}

        {hasEntries ? (
          <div className={styles.scroll} data-agent-versions-list>
            <div className={styles.column}>
              {error !== null && (
                <Alert
                  tone="danger"
                  title={t("agentVersions.loadError")}
                  description={error}
                  action={
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={loading}
                      onClick={() => void load(true)}
                    >
                      {t("agentVersions.retry")}
                    </Button>
                  }
                />
              )}

              {visibleVerified.length === 0 && visibleUnverified.length === 0 ? (
                <div className={styles.emptyFilter}>
                  <span className={styles.stateIcon} aria-hidden>
                    <Search size={18} strokeWidth={1.7} />
                  </span>
                  <p className={styles.stateText}>{t("agentVersions.noMatches")}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setFilter("all");
                      setQuery("");
                    }}
                  >
                    {t("agentVersions.resetFilters")}
                  </Button>
                </div>
              ) : (
                <>
                  {visibleVerified.length > 0 && (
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
                      </div>

                      {verifiedBlocks.map((block) =>
                        block.kind === "multi" ? (
                          <MultiPackageCard
                            key={block.group.entry.agentId}
                            group={block.group}
                            agent={agents.get(block.group.entry.agentId)}
                            busyKeys={busyKeys}
                            outcomes={outcomes}
                            onUpgrade={(item) =>
                              void runUpgrade({
                                key: item.key,
                                agentId: block.group.entry.agentId,
                                packageId: item.id,
                              })
                            }
                          />
                        ) : (
                          <div key={block.groups[0]!.entry.agentId} className={styles.soloList}>
                            {block.groups.map((group) => {
                              const item = group.entry.packages![0]!;
                              const agent = agents.get(group.entry.agentId);
                              const name = agent?.name ?? group.entry.agentId;
                              const iconAgent = agent ?? {
                                id: group.entry.agentId,
                                name,
                                command: [group.entry.agentId],
                              };
                              return (
                                <PackageRow
                                  key={group.entry.agentId}
                                  item={item}
                                  enabled={agent?.enabled !== false}
                                  busy={busyKeys.has(item.key) || item.upgrading}
                                  outcome={outcomes[item.key]}
                                  onUpgrade={() =>
                                    void runUpgrade({
                                      key: item.key,
                                      agentId: group.entry.agentId,
                                      packageId: item.id,
                                    })
                                  }
                                  solo={{
                                    agentId: group.entry.agentId,
                                    iconAgent,
                                    name,
                                    sharedWith: group.sharedWith,
                                  }}
                                />
                              );
                            })}
                          </div>
                        ),
                      )}
                    </section>
                  )}

                  {visibleUnverified.length > 0 && (
                    <section
                      className={styles.section}
                      data-section="unverified"
                      data-open={showUnverifiedBody}
                    >
                      {isFiltering ? (
                        <div className={styles.sectionHeader}>
                          <div className={styles.sectionHeading}>
                            <h3 className={styles.sectionTitle}>
                              {t("agentVersions.unverifiedTitle")}
                              <span className={styles.count}>{visibleUnverified.length}</span>
                            </h3>
                            <p className={styles.sectionHint}>
                              {t("agentVersions.unverifiedHint")}
                            </p>
                          </div>
                        </div>
                      ) : (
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
                          <span className={styles.count}>{visibleUnverified.length}</span>
                          {unverifiedOutdated > 0 && (
                            <span className={styles.outdatedCount}>
                              {t("agentVersions.unverifiedOutdated", { count: unverifiedOutdated })}
                            </span>
                          )}
                        </button>
                      )}
                      {showUnverifiedBody && (
                        <>
                          {!isFiltering && (
                            <p className={styles.sectionHint}>
                              {t("agentVersions.unverifiedHint")}
                            </p>
                          )}
                          <div className={styles.rows}>
                            {visibleUnverified.map((entry) => {
                              const key = `agent:${entry.agentId}`;
                              return (
                                <UnverifiedRow
                                  key={entry.agentId}
                                  entry={entry}
                                  agent={agents.get(entry.agentId)}
                                  busy={busyKeys.has(key)}
                                  outcome={outcomes[key]}
                                  onUpgrade={() =>
                                    void runUpgrade({
                                      key,
                                      agentId: entry.agentId,
                                      packageId: null,
                                    })
                                  }
                                />
                              );
                            })}
                          </div>
                        </>
                      )}
                    </section>
                  )}
                </>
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
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loading}
                  onClick={() => void load(true)}
                >
                  <RefreshCw {...ICON} />
                  {t("agentVersions.retry")}
                </Button>
              </>
            )}
            {error === null && loaded === null && <LoadingSkeleton />}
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
