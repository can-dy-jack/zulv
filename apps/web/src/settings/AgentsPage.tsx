import type { AgentInfo, AgentModelState, ProbeResult } from "@zulv/contracts";
import { useEffect, useRef, useState } from "react";
import {
  checkAgents,
  fetchAgentModels,
  getAgentModels,
  probeAgent,
  reorderAgents,
  useAgents,
} from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { useServerInfo } from "../state/hooks.ts";
import { loadQuotaTargets, useAgentQuotaEntry, useQuotaSupport } from "../usage/agentQuotaStore.ts";
import { quotaSummary } from "../usage/quotaSummary.ts";
import { AddProviderDialog, type AddProviderTarget } from "./AddProviderDialog.tsx";
import { AgentAdvancedTab } from "./agents/AgentAdvancedTab.tsx";
import { AgentCustomizeTab } from "./agents/AgentCustomizeTab.tsx";
import { AgentDetailHeader } from "./agents/AgentDetailHeader.tsx";
import { availableTabsForAgent, type AgentDetailTab } from "./agents/agentFilters.ts";
import { AgentListPane } from "./agents/AgentListPane.tsx";
import { AgentModelsTab } from "./agents/AgentModelsTab.tsx";
import { AgentOverviewTab } from "./agents/AgentOverviewTab.tsx";
import { AgentQuotaTab } from "./agents/AgentQuotaTab.tsx";
import styles from "./AgentsPage.module.css";

interface AgentDetailProps {
  readonly agent: AgentInfo;
  readonly isDefault: boolean;
  readonly activeTab: AgentDetailTab;
  readonly onTabChange: (tab: AgentDetailTab) => void;
  readonly onRemoved: () => void;
  readonly onAddAccount?: () => void;
  readonly autoFetchModels: boolean;
  readonly onModelsAutoFetched: () => void;
}

function AgentDetail({
  agent,
  isDefault,
  activeTab,
  onTabChange,
  onRemoved,
  onAddAccount,
  autoFetchModels,
  onModelsAutoFetched,
}: AgentDetailProps) {
  const [checking, setChecking] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | "running" | null>(null);
  const [modelState, setModelState] = useState<AgentModelState | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);

  const quotaSupport = useQuotaSupport(agent.id);
  const supportsQuota = quotaSupport.kind === "auto" || quotaSupport.kind === "heavy";
  const quotaEntry = useAgentQuotaEntry(agent.id);
  const summary = quotaSummary(quotaEntry.quota);
  const quotaBadge =
    summary === null
      ? null
      : summary.kind === "remaining"
        ? `${summary.percent}%`
        : (summary.balance ?? null);

  const tabs = availableTabsForAgent(agent, supportsQuota);
  const resolvedTab: AgentDetailTab = tabs.includes(activeTab) ? activeTab : "overview";

  useEffect(() => {
    let current = true;
    setModelState(null);
    setModelError(null);
    getAgentModels(agent.id).then(
      (next) => current && setModelState(next),
      (reason: unknown) => current && setModelError(errorText(reason)),
    );
    return () => {
      current = false;
    };
  }, [agent.id]);

  const fetchModels = () => {
    setFetchingModels(true);
    setModelError(null);
    fetchAgentModels(agent.id)
      .then(setModelState, (reason: unknown) => setModelError(errorText(reason)))
      .finally(() => setFetchingModels(false));
  };

  const autoFetched = useRef(false);
  const canAutoFetch =
    autoFetchModels &&
    !autoFetched.current &&
    !fetchingModels &&
    modelState !== null &&
    modelState.fetched === null &&
    agent.installed &&
    agent.auth !== "unauthenticated";

  useEffect(() => {
    if (!canAutoFetch) return;
    autoFetched.current = true;
    fetchModels();
    onModelsAutoFetched();
  });

  const recheck = () => {
    setChecking(true);
    checkAgents(agent.id)
      .catch(() => {})
      .finally(() => setChecking(false));
  };

  const runProbe = () => {
    setProbe("running");
    probeAgent(agent.id).then(setProbe, (reason: unknown) =>
      setProbe({ ok: false, ms: 0, error: errorText(reason) }),
    );
  };

  const modelCount =
    modelState === null
      ? null
      : (() => {
          const reportedIds = new Set((modelState.fetched?.models ?? []).map((m) => m.id));
          const customExtra = modelState.custom.filter((m) => !reportedIds.has(m.id)).length;
          return reportedIds.size + customExtra;
        })();

  return (
    <>
      <AgentDetailHeader
        agent={agent}
        isDefault={isDefault}
        activeTab={resolvedTab}
        onTabChange={onTabChange}
        supportsQuota={supportsQuota}
        quotaBadge={quotaBadge}
        modelCount={modelCount}
        checking={checking}
        probe={probe}
        onDismissProbe={() => setProbe(null)}
        onRefresh={recheck}
        onProbe={runProbe}
        {...(onAddAccount === undefined ? {} : { onAddAccount })}
        onJumpDanger={() => onTabChange("advanced")}
      />

      {resolvedTab === "overview" && (
        <AgentOverviewTab agent={agent} checking={checking} onRefresh={recheck} />
      )}
      {resolvedTab === "models" && (
        <AgentModelsTab
          agent={agent}
          state={modelState}
          fetching={fetchingModels}
          error={modelError}
          onStateChange={setModelState}
          onError={setModelError}
          onFetch={fetchModels}
        />
      )}
      {resolvedTab === "quota" && (
        <AgentQuotaTab
          agent={agent}
          support={quotaSupport}
          onGoOverview={() => onTabChange("overview")}
        />
      )}
      {resolvedTab === "customize" && <AgentCustomizeTab agent={agent} />}
      {resolvedTab === "advanced" && <AgentAdvancedTab agent={agent} onRemoved={onRemoved} />}
    </>
  );
}

/**
 * 供应商设置页（仅 admin 可见）：
 * 左侧为可搜索/筛选/拖拽排序的供应商列表，右侧为吸顶摘要头部 + 4 个语义标签页。
 */
export function AgentsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const list = useAgents();
  const [picked, setPicked] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AgentDetailTab>("overview");
  const [fresh, setFresh] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [addTarget, setAddTarget] = useState<AddProviderTarget | "any" | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const isAdmin = info !== null && info.scopes.includes("admin");
  const quotaTargetsKey =
    list === null
      ? ""
      : list.agents
          .filter((agent) => agent.listed)
          .map((agent) => `${agent.id}:${agent.enabled ? 1 : 0}`)
          .join(",");
  const prevTargetsKey = useRef<string | null>(null);

  useEffect(() => {
    if (!isAdmin || quotaTargetsKey === "") return;
    const changed = prevTargetsKey.current !== null && prevTargetsKey.current !== quotaTargetsKey;
    prevTargetsKey.current = quotaTargetsKey;
    loadQuotaTargets(changed);
  }, [isAdmin, quotaTargetsKey]);

  if (!isAdmin) return null;
  if (list === null) return <div className={styles.loading}>{t("common.loading")}</div>;

  const adding = addTarget !== null;
  const listed = list.agents.filter((agent) => agent.listed);
  const selected = listed.find((agent) => agent.id === picked) ?? listed[0];

  const onReorder = (ids: string[]) => {
    setOrderError(null);
    reorderAgents(ids).catch((reason: unknown) => setOrderError(errorText(reason)));
  };

  const addAccountFor = (agent: AgentInfo): AddProviderTarget | undefined => {
    if (agent.id === "demo") return undefined;
    if (agent.source === "builtin") return { source: "builtin", base: agent.base ?? agent.id };
    if (agent.source === "registry" && agent.base !== undefined)
      return {
        source: "registry",
        base: agent.base,
        name: agent.name,
        ...(agent.isolation === undefined ? {} : { isolation: agent.isolation }),
      };
    return undefined;
  };
  const selectedAddTarget = selected === undefined ? undefined : addAccountFor(selected);

  return (
    <div className={styles.host}>
      <div className={styles.split}>
        <AgentListPane
          agents={listed}
          defaultAgentId={list.defaultAgentId}
          selectedId={selected?.id}
          checkingAll={checkingAll}
          orderError={orderError}
          onSelect={setPicked}
          onAdd={() => setAddTarget("any")}
          onRefreshAll={() => {
            setCheckingAll(true);
            checkAgents()
              .catch(() => {})
              .finally(() => setCheckingAll(false));
          }}
          onReorder={onReorder}
        />

        <div className={styles.detailPane}>
          {selected !== undefined && (
            <AgentDetail
              key={selected.id}
              agent={selected}
              isDefault={selected.id === list.defaultAgentId}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              onRemoved={() => {
                setPicked(null);
                setActiveTab("overview");
              }}
              {...(selectedAddTarget === undefined
                ? {}
                : { onAddAccount: () => setAddTarget(selectedAddTarget) })}
              autoFetchModels={fresh === selected.id && !adding}
              onModelsAutoFetched={() => setFresh(null)}
            />
          )}
        </div>
      </div>

      {adding && (
        <AddProviderDialog
          open
          onOpenChange={(next) => {
            if (!next) setAddTarget(null);
          }}
          list={list}
          {...(addTarget === "any" ? {} : { initialTarget: addTarget })}
          onCreated={(agentId) => {
            setPicked(agentId);
            setFresh(agentId);
            setActiveTab("overview");
          }}
        />
      )}
    </div>
  );
}
