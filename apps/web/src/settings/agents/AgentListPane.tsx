import type { AgentInfo } from "@zulv/contracts";
import { GripVertical, Plus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useState, type CSSProperties } from "react";
import { agentProblem } from "../../agents/agentChoice.ts";
import { setAgentEnabled, useAgentVersions } from "../../agents/agents.ts";
import { canUpgradeVersionEntry } from "../../agents/agentVersions.ts";
import { useTranslation } from "../../i18n/index.ts";
import { errorText } from "../../i18n/messages.ts";
import { ProviderIcon } from "../../icons/ProviderIcon.tsx";
import { Button } from "../../ui/Button.tsx";
import { SortableItem, SortableList } from "../../ui/Sortable.tsx";
import { Switch } from "../../ui/Switch.tsx";
import {
  filterProviders,
  formatAgentAccount,
  isSimulatedAgent,
  providerCounts,
  type ProviderFilterMode,
} from "./agentFilters.ts";
import styles from "./AgentListPane.module.css";

type Status = { readonly tone: "ok" | "warn" | "off"; readonly text: string };

export function useAgentStatus(agent: AgentInfo): Status {
  const { t } = useTranslation();
  switch (agentProblem(agent)) {
    case "disabled":
      return { tone: "off", text: t("agents.statusOff") };
    case "notInstalled":
      return { tone: "warn", text: t("agents.notFound", { command: agent.command[0] ?? "" }) };
    case "notSignedIn":
      return { tone: "warn", text: t("agents.statusNotSignedIn") };
    case "failed":
      return { tone: "warn", text: t("agents.statusFailed") };
    case null:
      return { tone: "ok", text: t("agents.available") };
  }
}

interface ListRowProps {
  readonly agent: AgentInfo;
  readonly isDefault: boolean;
  readonly selected: boolean;
  readonly sortable: boolean;
  readonly hasUpgrade: boolean;
  readonly onSelect: () => void;
}

function ListRow({ agent, isDefault, selected, sortable, hasUpgrade, onSelect }: ListRowProps) {
  const { t } = useTranslation();
  const status = useAgentStatus(agent);
  const [error, setError] = useState<string | null>(null);
  const accountFull = formatAgentAccount(agent);
  const statusLine =
    error ??
    (status.tone === "ok" && agent.account !== undefined ? agent.account.label : status.text);
  const statusTitle =
    error ??
    (status.tone === "ok" && accountFull !== null
      ? `${accountFull} · ${status.text}`
      : status.text);

  return (
    <div
      className={styles.listRow}
      data-selected={selected || undefined}
      data-off={!agent.enabled || undefined}
      data-colored={agent.color !== undefined || undefined}
      data-sortable={sortable || undefined}
      data-agent-row={agent.id}
      style={
        agent.color === undefined ? undefined : ({ "--row-color": agent.color } as CSSProperties)
      }
    >
      <button
        type="button"
        className={styles.listSelect}
        aria-pressed={selected}
        aria-label={t("agents.select", { name: agent.name })}
        onClick={onSelect}
      />
      <span className={styles.listIcon}>
        <span className={styles.providerGlyph}>
          <ProviderIcon agent={agent} size="md" />
        </span>
        {sortable && (
          <span className={styles.dragGlyph} aria-hidden>
            <GripVertical size={15} strokeWidth={1.8} />
          </span>
        )}
      </span>
      <span className={styles.listText}>
        <span className={styles.listName}>
          <span className={styles.listNameText}>{agent.name}</span>
          {isSimulatedAgent(agent) && (
            <span className={styles.badge} title={t("agents.simulatedHint")}>
              {t("agents.simulatedBadge")}
            </span>
          )}
          {isDefault && <span className={styles.badge}>{t("agents.default")}</span>}
        </span>
        <span className={styles.listStatus} title={statusTitle}>
          <span className={styles.dot} data-tone={status.tone} aria-hidden />
          <span className={styles.listStatusText}>{statusLine}</span>
          {hasUpgrade && <span className={styles.upgradePill}>{t("agents.upgradeBadge")}</span>}
        </span>
      </span>
      <Switch
        checked={agent.enabled}
        aria-label={t("agents.enableNamed", { name: agent.name })}
        onCheckedChange={(enabled) => {
          setError(null);
          setAgentEnabled(agent.id, enabled).catch((reason: unknown) =>
            setError(errorText(reason)),
          );
        }}
      />
    </div>
  );
}

interface AgentListPaneProps {
  readonly agents: readonly AgentInfo[];
  readonly defaultAgentId: string | null;
  readonly selectedId: string | undefined;
  readonly checkingAll: boolean;
  readonly orderError: string | null;
  readonly onSelect: (id: string) => void;
  readonly onAdd: () => void;
  readonly onRefreshAll: () => void;
  readonly onReorder: (ids: string[]) => void;
}

const SEARCH_THRESHOLD = 6;
const FILTER_THRESHOLD = 4;

/** 左侧供应商列表：支持搜索、状态筛选、拖拽排序（未筛选时）与固定吸底添加入口。 */
export function AgentListPane({
  agents,
  defaultAgentId,
  selectedId,
  checkingAll,
  orderError,
  onSelect,
  onAdd,
  onRefreshAll,
  onReorder,
}: AgentListPaneProps) {
  const { t } = useTranslation();
  const versions = useAgentVersions();
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<ProviderFilterMode>("all");

  const counts = useMemo(() => providerCounts(agents), [agents]);
  const visible = useMemo(() => filterProviders(agents, query, mode), [agents, query, mode]);
  const isFiltered = query.trim() !== "" || mode !== "all";
  const showSearch = agents.length >= SEARCH_THRESHOLD || query !== "";
  const showFilters = agents.length >= FILTER_THRESHOLD || counts.attention > 0;

  const upgradeIds = useMemo(() => {
    const set = new Set<string>();
    if (versions === null) return set;
    for (const agent of agents) {
      const entry = versions.versions.find((candidate) => candidate.agentId === agent.id);
      if (entry !== undefined && canUpgradeVersionEntry(entry, agent)) set.add(agent.id);
    }
    return set;
  }, [versions, agents]);

  const filterModes: ReadonlyArray<{
    readonly id: ProviderFilterMode;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "all", label: t("agents.list.filterAll"), count: counts.all },
    { id: "enabled", label: t("agents.list.filterEnabled"), count: counts.enabled },
    { id: "attention", label: t("agents.list.filterAttention"), count: counts.attention },
  ];

  return (
    <div className={styles.pane} data-agent-list-pane="">
      <div className={styles.top}>
        <div className={styles.head}>
          <span className={styles.headTitle}>
            <span>{t("agents.providers")}</span>
            <span className={styles.headCount}>{agents.length}</span>
          </span>
          <Button
            size="xs"
            variant="ghost"
            icon
            aria-label={t("agents.refreshAll")}
            title={t("agents.refreshAll")}
            disabled={checkingAll}
            onClick={onRefreshAll}
          >
            <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        </div>

        {showSearch && (
          <div className={styles.searchWrap}>
            <Search size={12} strokeWidth={1.8} aria-hidden />
            <input
              type="text"
              className={styles.searchInput}
              value={query}
              placeholder={t("agents.list.searchPlaceholder")}
              aria-label={t("agents.list.searchPlaceholder")}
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
                aria-label={t("agents.list.clearSearch")}
                onClick={() => setQuery("")}
              >
                <X size={12} strokeWidth={2} aria-hidden />
              </button>
            )}
          </div>
        )}

        {showFilters && (
          <div
            className={styles.filters}
            role="group"
            aria-label={t("agents.list.filterLabel")}
            data-agent-filters=""
          >
            {filterModes.map((item) => (
              <button
                key={item.id}
                type="button"
                className={styles.filterPill}
                aria-pressed={mode === item.id}
                data-filter-mode={item.id}
                data-attention={item.id === "attention" && item.count > 0 ? "true" : undefined}
                onClick={() => setMode(item.id)}
              >
                <span>{item.label}</span>
                <span className={styles.filterNum}>{item.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className={styles.scroll}>
        {visible.length === 0 ? (
          <div className={styles.empty}>{t("agents.list.empty")}</div>
        ) : isFiltered ? (
          visible.map((agent) => (
            <ListRow
              key={agent.id}
              agent={agent}
              isDefault={agent.id === defaultAgentId}
              selected={agent.id === selectedId}
              sortable={false}
              hasUpgrade={upgradeIds.has(agent.id)}
              onSelect={() => onSelect(agent.id)}
            />
          ))
        ) : (
          <SortableList ids={visible.map((agent) => agent.id)} onReorder={onReorder}>
            {visible.map((agent) => (
              <SortableItem key={agent.id} id={agent.id}>
                <ListRow
                  agent={agent}
                  isDefault={agent.id === defaultAgentId}
                  selected={agent.id === selectedId}
                  sortable
                  hasUpgrade={upgradeIds.has(agent.id)}
                  onSelect={() => onSelect(agent.id)}
                />
              </SortableItem>
            ))}
          </SortableList>
        )}
        {orderError !== null && <div className={styles.orderError}>{orderError}</div>}
      </div>

      <div className={styles.footer}>
        <button type="button" className={styles.addBtn} data-add-provider onClick={onAdd}>
          <Plus size={14} strokeWidth={1.9} aria-hidden />
          <span>{t("agents.addSection")}</span>
        </button>
      </div>
    </div>
  );
}
