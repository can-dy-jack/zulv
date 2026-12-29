import type { AgentInfo, ProbeResult } from "@zulv/contracts";
import {
  Activity,
  Check,
  CheckCircle2,
  Gauge,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { agentProblem } from "../../agents/agentChoice.ts";
import { saveAgent, setAgentEnabled, setAgentIcon } from "../../agents/agents.ts";
import { useTranslation } from "../../i18n/index.ts";
import { errorText } from "../../i18n/messages.ts";
import { ProviderIcon } from "../../icons/ProviderIcon.tsx";
import { Alert } from "../../ui/Alert.tsx";
import { Button } from "../../ui/Button.tsx";
import { Menu, type MenuItem } from "../../ui/Menu.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { TabList } from "../../ui/TabList.tsx";
import { IconPicker } from "../IconPicker.tsx";
import styles from "./AgentDetailHeader.module.css";
import {
  availableTabsForAgent,
  formatAgentAccount,
  isSimulatedAgent,
  type AgentDetailTab,
} from "./agentFilters.ts";
import { useAgentStatus } from "./AgentListPane.tsx";

interface AgentDetailHeaderProps {
  readonly agent: AgentInfo;
  readonly isDefault: boolean;
  readonly activeTab: AgentDetailTab;
  readonly onTabChange: (tab: AgentDetailTab) => void;
  readonly supportsQuota: boolean;
  readonly quotaBadge: string | null;
  readonly modelCount: number | null;
  readonly checking: boolean;
  readonly probe: ProbeResult | "running" | null;
  readonly onDismissProbe: () => void;
  readonly onRefresh: () => void;
  readonly onProbe: () => void;
  readonly onAddAccount?: () => void;
  readonly onJumpDanger: () => void;
}

/** 供应商详情吸顶头部：图标、内联改名、状态胶囊、主动作条、条件告警与语义 Tab 导航。 */
export function AgentDetailHeader({
  agent,
  isDefault,
  activeTab,
  onTabChange,
  supportsQuota,
  quotaBadge,
  modelCount,
  checking,
  probe,
  onDismissProbe,
  onRefresh,
  onProbe,
  onAddAccount,
  onJumpDanger,
}: AgentDetailHeaderProps) {
  const { t } = useTranslation();
  const status = useAgentStatus(agent);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(agent.name);
  const [savingName, setSavingName] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canRename = !agent.builtin;
  const account = formatAgentAccount(agent);
  const problem = agentProblem(agent);
  const tabs = availableTabsForAgent(agent, supportsQuota);

  const commitRename = async () => {
    const trimmed = draftName.trim();
    if (trimmed === "" || trimmed === agent.name) {
      setRenaming(false);
      setDraftName(agent.name);
      return;
    }
    setSavingName(true);
    setError(null);
    try {
      await saveAgent({
        agentId: agent.id,
        name: trimmed,
        kind: agent.kind,
        command: agent.command.join(" "),
      });
      setRenaming(false);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSavingName(false);
    }
  };

  const menuItems: MenuItem[] = [
    {
      label: checking ? t("agents.refreshing") : t("agents.refresh"),
      icon: <RefreshCw size={14} strokeWidth={1.75} aria-hidden />,
      disabled: checking || !agent.enabled || !agent.installed,
      onSelect: onRefresh,
    },
    ...(agent.id !== "demo"
      ? [
          {
            label: agent.builtin ? t("agents.reset") : t("common.delete"),
            icon: agent.builtin ? (
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
            ) : (
              <Trash2 size={14} strokeWidth={1.75} aria-hidden />
            ),
            danger: true,
            separatorBefore: true,
            onSelect: onJumpDanger,
          },
        ]
      : []),
  ];

  const tabMeta: Record<AgentDetailTab, { readonly label: ReactNode; readonly icon: ReactNode }> = {
    overview: {
      label: t("agents.tabs.overview"),
      icon: <ShieldCheck size={14} strokeWidth={1.75} aria-hidden />,
    },
    models: {
      label: (
        <span className={styles.tabLabel}>
          <span>{t("agents.tabs.models")}</span>
          {modelCount !== null && <span className={styles.tabCount}>{modelCount}</span>}
        </span>
      ),
      icon: <Sparkles size={14} strokeWidth={1.75} aria-hidden />,
    },
    quota: {
      label: (
        <span className={styles.tabLabel}>
          <span>{t("agents.tabs.quota")}</span>
          {quotaBadge !== null && <span className={styles.tabCount}>{quotaBadge}</span>}
        </span>
      ),
      icon: <Gauge size={14} strokeWidth={1.75} aria-hidden />,
    },
    customize: {
      label: t("agents.tabs.customize"),
      icon: <Palette size={14} strokeWidth={1.75} aria-hidden />,
    },
    advanced: {
      label: t("agents.tabs.advanced"),
      icon: <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden />,
    },
  };

  const sourceLabel =
    agent.source === "builtin"
      ? agent.builtin
        ? t("agents.builtin")
        : t("agents.sourceBuiltinInstance")
      : agent.source === "registry"
        ? t("agents.sourceRegistry")
        : t("agents.customAgent");

  return (
    <div className={styles.sticky} data-agent-detail-header={agent.id}>
      <div className={styles.topRow}>
        <div className={styles.identity}>
          {agent.id === "demo" ? (
            <ProviderIcon agent={agent} size="xl" />
          ) : (
            <IconPicker
              agent={agent}
              onChange={(icon) => {
                setError(null);
                setAgentIcon(agent.id, icon).catch((reason: unknown) =>
                  setError(errorText(reason)),
                );
              }}
            />
          )}

          <div className={styles.titleBlock}>
            {renaming ? (
              <form
                className={styles.renameForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  void commitRename();
                }}
              >
                <input
                  type="text"
                  className={styles.renameInput}
                  value={draftName}
                  aria-label={t("agents.name")}
                  disabled={savingName}
                  autoFocus
                  onChange={(event) => setDraftName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setRenaming(false);
                      setDraftName(agent.name);
                    }
                  }}
                />
                <Button
                  type="submit"
                  size="xs"
                  variant="primary"
                  icon
                  disabled={savingName || draftName.trim() === ""}
                  aria-label={t("agents.save")}
                >
                  <Check size={13} strokeWidth={2} aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  icon
                  aria-label={t("common.cancel")}
                  onClick={() => {
                    setRenaming(false);
                    setDraftName(agent.name);
                  }}
                >
                  <X size={13} strokeWidth={2} aria-hidden />
                </Button>
              </form>
            ) : (
              <div className={styles.nameRow}>
                <span className={styles.name}>{agent.name}</span>
                {isSimulatedAgent(agent) && (
                  <span className={styles.simulatedBadge} title={t("agents.simulatedHint")}>
                    {t("agents.simulatedBadge")}
                  </span>
                )}
                {canRename && (
                  <button
                    type="button"
                    className={styles.renameBtn}
                    data-rename-agent={agent.id}
                    title={t("agents.rename")}
                    aria-label={t("agents.rename")}
                    onClick={() => {
                      setDraftName(agent.name);
                      setRenaming(true);
                    }}
                  >
                    <Pencil size={12} strokeWidth={1.8} aria-hidden />
                  </button>
                )}
              </div>
            )}

            <div className={styles.metaRow}>
              <span className={styles.statusChip} data-tone={status.tone}>
                <span className={styles.dot} aria-hidden />
                <span>{status.tone === "ok" && account !== null ? account : status.text}</span>
              </span>
              <span className={styles.metaSep} aria-hidden>
                ·
              </span>
              <span>{agent.kind === "pi" ? t("agents.kindPi") : t("agents.kindAcp")}</span>
              <span className={styles.metaSep} aria-hidden>
                ·
              </span>
              <span>{sourceLabel}</span>
              {!agent.builtin && (
                <>
                  <span className={styles.metaSep} aria-hidden>
                    ·
                  </span>
                  <span>{agent.id}</span>
                </>
              )}
              {isDefault && (
                <>
                  <span className={styles.metaSep} aria-hidden>
                    ·
                  </span>
                  <span>{t("agents.default")}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className={styles.actions}>
          <span className={styles.enableWrap}>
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
          </span>
          <Button size="sm" onClick={onProbe} disabled={probe === "running" || !agent.installed}>
            <Activity size={13} strokeWidth={1.75} aria-hidden />
            {probe === "running" ? t("agents.testing") : t("agents.test")}
          </Button>
          {onAddAccount !== undefined && (
            <Button size="sm" variant="outline" data-add-account onClick={onAddAccount}>
              <Plus size={13} strokeWidth={1.75} aria-hidden />
              {agent.isolation?.supported === true
                ? t("agents.addAccount")
                : t("agents.addAnotherInstance")}
            </Button>
          )}
          <Menu
            items={menuItems}
            trigger={
              <Button
                size="sm"
                variant="ghost"
                icon
                aria-label={t("agents.moreActions")}
                title={t("agents.moreActions")}
              >
                <MoreHorizontal size={15} strokeWidth={1.8} aria-hidden />
              </Button>
            }
          />
        </div>
      </div>

      {error !== null && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}

      {probe !== null && probe !== "running" && (
        <div className={styles.probeBar} data-tone={probe.ok ? "ok" : "danger"} role="status">
          <span className={styles.probeLead}>
            {probe.ok ? (
              <CheckCircle2 size={14} strokeWidth={1.85} aria-hidden />
            ) : (
              <XCircle size={14} strokeWidth={1.85} aria-hidden />
            )}
            <span>
              {probe.ok
                ? t("agents.testOk", { ms: probe.ms })
                : t("agents.testBad", { detail: probe.error ?? "" })}
            </span>
          </span>
          <button
            type="button"
            className={styles.dismissBtn}
            aria-label={t("common.close")}
            onClick={onDismissProbe}
          >
            <X size={13} strokeWidth={2} aria-hidden />
          </button>
        </div>
      )}

      {problem === "notInstalled" && activeTab !== "overview" && (
        <Alert
          tone="warning"
          title={t("agents.notFound", { command: agent.command[0] ?? "" })}
          action={
            <Button size="xs" onClick={() => onTabChange("overview")}>
              {t("agents.banner.goInstall")}
            </Button>
          }
        />
      )}

      {problem === "notSignedIn" && activeTab !== "overview" && (
        <Alert
          tone="warning"
          title={t("agents.statusNotSignedIn")}
          action={
            <Button size="xs" onClick={() => onTabChange("overview")}>
              {t("agents.banner.goSignIn")}
            </Button>
          }
        />
      )}

      {problem === "failed" && (
        <Alert
          tone="danger"
          title={t("agents.statusFailed")}
          description={agent.message}
          action={
            <Button size="xs" disabled={checking} onClick={onRefresh}>
              {checking ? t("agents.refreshing") : t("agents.refresh")}
            </Button>
          }
        />
      )}

      <div className={styles.tabBar}>
        <TabList
          variant="underline"
          value={activeTab}
          onChange={onTabChange}
          label={t("agents.tabs.label")}
          tabs={tabs.map((id) => ({
            value: id,
            label: tabMeta[id].label,
            icon: tabMeta[id].icon,
          }))}
        />
      </div>
    </div>
  );
}
