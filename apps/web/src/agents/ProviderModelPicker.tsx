import type { AgentList } from "@zulv/contracts";
import { Command } from "cmdk";
import { Check, ChevronDown, Search, Settings2, Star } from "lucide-react";
import { useState } from "react";
import { agentProblem, isPickable } from "./agentChoice.ts";
import { refreshAgents, setModelFavorite } from "./agents.ts";
import { useCommands } from "../commands/registry.ts";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import styles from "./ProviderModelPicker.module.css";
import {
  FAVORITES_TAB,
  initialTab,
  rowKey,
  searchRows,
  sidebarAgents,
  tabRows,
  type PickerRow,
  type PickerSelection,
} from "./providerPicker.ts";
import { openSettings } from "../settings/openSettings.ts";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

interface ProviderModelPickerProps {
  readonly agents: AgentList | null;
  /** 当前的 Provider 和模型;列表还没拿到时为 null。 */
  readonly value: PickerSelection | null;
  readonly onChange: (selection: PickerSelection) => void;
  /** 某一项为什么不能选(例如有回合在跑时不能换 Provider);能选返回 null。 */
  readonly disabledReason?: (selection: PickerSelection) => string | null;
  /** admin 才能去设置里管理 Provider 和模型。 */
  readonly canManage: boolean;
  /** 能发消息的连接才能收藏模型。 */
  readonly canFavorite: boolean;
  readonly disabled?: boolean;
  /** 列表底下的一行提示(例如"从下一条消息起生效")。 */
  readonly hint?: string | undefined;
}

/**
 * 输入框里的 Provider + 模型选择(照 Dispatch):左边一列是收藏和各个 Provider,右边是搜索框和模型列表;
 * 搜索跨所有 Provider。模型列表是设置里留下的那部分,不会在这里去问 Provider。
 */
const PROBLEM_TOOLTIP = {
  disabled: "agent.disabledTooltip",
  notInstalled: "agent.notInstalledTooltip",
  notSignedIn: "agent.notSignedInTooltip",
  failed: "agent.failedTooltip",
} as const;

export function ProviderModelPicker({
  agents,
  value,
  onChange,
  disabledReason,
  canManage,
  canFavorite,
  disabled = false,
  hint,
}: ProviderModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(FAVORITES_TAB);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState("");
  const currentAgentId = value?.agentId ?? null;
  const currentAgent = agents?.agents.find((agent) => agent.id === currentAgentId);
  const currentModel =
    value?.modelId == null
      ? undefined
      : currentAgent?.models.find((model) => model.id === value.modelId);
  const modelLabel =
    value === null
      ? t("agent.label")
      : value.modelId === null
        ? t("model.default")
        : (currentModel?.name ?? value.modelId);
  const triggerTitle = [currentAgent?.name, modelLabel].filter(Boolean).join(" · ");

  const changeOpen = (next: boolean) => {
    if (next && (disabled || agents === null)) return;
    setOpen(next);
    if (!next || agents === null) return;
    setQuery("");
    setTab(initialTab(agents, currentAgentId));
    void refreshAgents();
  };

  useCommands([
    {
      id: "toggle-model-picker",
      title: t("shortcuts.toggle-model-picker"),
      group: t("groups.thread"),
      enabled: !disabled && agents !== null,
      run: () => changeOpen(!open),
    },
  ]);

  const searching = query.trim() !== "";
  const rows =
    agents === null
      ? []
      : searching
        ? searchRows(agents, query, currentAgentId, t("model.default"))
        : tabRows(agents, tab);
  const sidebar = agents === null ? [] : sidebarAgents(agents, currentAgentId);
  const selectedKey = value === null ? null : rowKey(value);
  // 换了标签或搜索之后,高亮落在当前选中的那项(没有就第一项),方便直接用 ↑↓ ↵
  const activeKey = rows.some((row) => row.key === highlight)
    ? highlight
    : ((rows.find((row) => row.key === selectedKey) ?? rows[0])?.key ?? "");

  const reasonOf = (row: PickerRow): string | null => {
    switch (agentProblem(row.agent)) {
      case "disabled":
        return t("agent.disabledShort");
      case "notInstalled":
        return t("agent.notInstalled");
      case "notSignedIn":
        return t("agent.notSignedIn");
      case "failed":
        return t("agent.failed");
      case null:
        return disabledReason?.(row) ?? null;
    }
  };

  const select = (row: PickerRow) => {
    setOpen(false);
    if (row.key !== selectedKey) onChange({ agentId: row.agentId, modelId: row.modelId });
  };

  return (
    <Popover
      open={open}
      onOpenChange={changeOpen}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || agents === null}
          aria-label={t("model.pick")}
          title={triggerTitle === "" ? t("model.pick") : `${triggerTitle} · ${t("model.pick")}`}
          data-model-picker
        >
          {currentAgent !== undefined && <ProviderIcon agent={currentAgent} />}
          <span className={styles.triggerLabel}>{modelLabel}</span>
          <ChevronDown size={13} strokeWidth={1.75} className={styles.triggerChevron} aria-hidden />
        </Button>
      }
    >
      <div className={styles.root} data-model-picker-content>
        {!searching && sidebar.length > 0 && (
          <div className={styles.sidebar} role="toolbar" aria-orientation="vertical">
            <Tooltip
              side="left"
              sideOffset={8}
              delayDuration={150}
              trigger={
                <span className={styles.tabWrap}>
                  <button
                    type="button"
                    className={styles.tab}
                    aria-pressed={tab === FAVORITES_TAB}
                    aria-label={t("model.favorites")}
                    onClick={() => setTab(FAVORITES_TAB)}
                  >
                    <Star size={16} strokeWidth={1.75} fill="currentColor" aria-hidden />
                  </button>
                </span>
              }
            >
              {t("model.favorites")}
            </Tooltip>
            <div className={styles.divider} aria-hidden />
            {sidebar.map((agent) => {
              const usable = isPickable(agent) || agent.id === currentAgentId;
              const problem = agentProblem(agent);
              const tooltip =
                problem === null ? agent.name : t(PROBLEM_TOOLTIP[problem], { name: agent.name });
              return (
                <Tooltip
                  key={agent.id}
                  side="left"
                  sideOffset={8}
                  delayDuration={150}
                  trigger={
                    <span className={styles.tabWrap} data-disabled={!usable || undefined}>
                      <button
                        type="button"
                        className={styles.tab}
                        aria-pressed={tab === agent.id}
                        aria-label={tooltip}
                        disabled={!usable}
                        data-provider-tab={agent.id}
                        onClick={() => setTab(agent.id)}
                      >
                        <ProviderIcon agent={agent} size="md" />
                      </button>
                    </span>
                  }
                >
                  {tooltip}
                </Tooltip>
              );
            })}
          </div>
        )}
        <Command
          className={styles.main}
          shouldFilter={false}
          loop
          value={activeKey}
          onValueChange={setHighlight}
        >
          <div className={styles.inputRow}>
            <Search size={14} strokeWidth={1.75} aria-hidden />
            <Command.Input
              className={styles.input}
              placeholder={t("model.search")}
              value={query}
              onValueChange={setQuery}
              autoFocus
            />
          </div>
          <Command.List className={styles.list}>
            <Command.Empty className={styles.empty}>
              {searching
                ? t("model.noMatch")
                : tab === FAVORITES_TAB
                  ? t("model.noFavorites")
                  : t("model.none")}
            </Command.Empty>
            {rows.map((row) => {
              const reason = reasonOf(row);
              const selected = row.key === selectedKey;
              return (
                <Command.Item
                  key={row.key}
                  value={row.key}
                  className={styles.row}
                  disabled={reason !== null && !selected}
                  data-disabled-row={(reason !== null && !selected) || undefined}
                  title={reason ?? row.description ?? row.modelId ?? undefined}
                  onSelect={() => select(row)}
                >
                  <ProviderIcon agent={row.agent} />
                  <span className={styles.name}>
                    {row.name ?? t("model.default")}
                    <span className={styles.srOnly}>, {row.agent.name}</span>
                  </span>
                  {selected && (
                    <Check size={14} strokeWidth={2} className={styles.check} aria-hidden />
                  )}
                  {row.name === null && (
                    <span className={styles.detail}>{t("model.defaultDetail")}</span>
                  )}
                  {canFavorite && row.modelId !== null && (
                    <Button
                      variant="ghost"
                      size="xs"
                      icon
                      className={row.favorite ? styles.starOn : styles.star}
                      aria-label={row.favorite ? t("model.unfavorite") : t("model.favorite")}
                      title={row.favorite ? t("model.unfavorite") : t("model.favorite")}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        void setModelFavorite(row.agentId, row.modelId!, !row.favorite).catch(
                          () => {},
                        );
                      }}
                    >
                      <Star
                        size={12}
                        strokeWidth={1.75}
                        fill={row.favorite ? "currentColor" : "none"}
                        className={row.favorite ? styles.starredIcon : undefined}
                        aria-hidden
                      />
                    </Button>
                  )}
                </Command.Item>
              );
            })}
          </Command.List>
          {hint !== undefined && <div className={styles.hint}>{hint}</div>}
          {canManage && (
            <button
              type="button"
              className={styles.footer}
              onClick={() => {
                setOpen(false);
                openSettings("agents");
              }}
            >
              <Settings2 size={14} strokeWidth={1.75} aria-hidden />
              {t("agent.manage")}
            </button>
          )}
        </Command>
      </div>
    </Popover>
  );
}
