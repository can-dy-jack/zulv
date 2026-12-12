import type { AgentList } from "@zulv/contracts";
import { Command } from "cmdk";
import { Check, ChevronDown, Search, Settings2, Star } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { agentProblem, isPickable } from "./agentChoice.ts";
import { refreshAgents, setModelFavorite } from "./agents.ts";
import { useCommands } from "../commands/registry.ts";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { ModelBadges, describeModel, modelTranslate } from "./ModelBadges.tsx";
import {
  effectiveContextWindow,
  effectiveThinkingLevel,
  formatTokens,
  selectedModel,
  selectableThinkingLevels,
  thinkingLevelLabel,
} from "./modelInfo.ts";
import { ThinkingColumn } from "./ThinkingColumn.tsx";
import styles from "./ProviderModelPicker.module.css";
import {
  centeredScrollTop,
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
  /**
   * 思考强度并进这个浮层(照 Dispatch):右边多一列,列出选中模型的档位;有档位时选完模型焦点移到那一列。
   * 触发器上模型名后面带当前的档位。不传就没有这一列。浮层从不因为选择而自己关。
   */
  readonly thinking?: {
    /** 线程里已经选的强度;null = 没选过(agent 的默认)。 */
    readonly level: string | null;
    readonly onChange: (level: string) => void;
  };
  /** 上下文大小(放在强度那一列下面,模型能选两档以上才出现);要和 `thinking` 一起用。 */
  readonly context?: {
    /** 线程里已经选的大小;null = agent 的默认。 */
    readonly value: number | null;
    readonly onChange: (size: number | null) => void;
  };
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

/** 把滚动容器里的目标项滚到居中可见位置;只改容器自身的 scrollTop,不连带滚外层。 */
function scrollChildIntoView(container: HTMLElement, target: HTMLElement): void {
  const cRect = container.getBoundingClientRect();
  const tRect = target.getBoundingClientRect();
  container.scrollTop = centeredScrollTop({
    containerTop: cRect.top,
    containerHeight: cRect.height,
    clientHeight: container.clientHeight,
    scrollHeight: container.scrollHeight,
    scrollTop: container.scrollTop,
    targetTop: tRect.top,
    targetHeight: tRect.height,
  });
}

export function ProviderModelPicker({
  agents,
  value,
  onChange,
  disabledReason,
  canManage,
  canFavorite,
  disabled = false,
  hint,
  thinking,
  context,
}: ProviderModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(FAVORITES_TAB);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState("");
  // 刚点了某个模型、`value` 还没跟上(要等服务端回来)时,右边那列已经按新模型显示
  const [picked, setPicked] = useState<PickerSelection | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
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
  const columnSelection = picked ?? value;
  const columnModel = selectedModel(agents, columnSelection);
  const columnAgent = agents?.agents.find((agent) => agent.id === columnSelection?.agentId);
  const columnLabel =
    columnSelection === null
      ? ""
      : columnSelection.modelId === null
        ? t("model.default")
        : (columnAgent?.models.find((model) => model.id === columnSelection.modelId)?.name ??
          columnSelection.modelId);
  const activeLevel = effectiveThinkingLevel(selectedModel(agents, value), thinking?.level ?? null);
  const activeLevelEntry = selectableThinkingLevels(selectedModel(agents, value)).find(
    (entry) => entry.id === activeLevel,
  );
  const levelSuffix =
    thinking === undefined || activeLevelEntry === undefined
      ? null
      : thinkingLevelLabel(activeLevelEntry, t);
  const activeContext = effectiveContextWindow(
    selectedModel(agents, value),
    context?.value ?? null,
  );
  const contextSuffix = activeContext === null ? null : formatTokens(activeContext);
  const triggerTitle = [currentAgent?.name, modelLabel, levelSuffix, contextSuffix]
    .filter(Boolean)
    .join(" · ");

  const changeOpen = (next: boolean) => {
    if (next && (disabled || agents === null)) return;
    setOpen(next);
    setPicked(null);
    if (!next || agents === null) return;
    setQuery("");
    setHighlight("");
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

  // 打开浮层(或清掉搜索词恢复左列)时,把当前选中的供应商滚进左列可见区
  useLayoutEffect(() => {
    if (!open || searching) return;
    const sync = () => {
      const sidebarEl = sidebarRef.current;
      const activeTab = sidebarEl?.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (sidebarEl != null && activeTab != null) scrollChildIntoView(sidebarEl, activeTab);
    };
    sync();
    const frame = window.requestAnimationFrame(sync);
    return () => window.cancelAnimationFrame(frame);
  }, [open, searching]);

  // 打开浮层或切换标签时,把当前选中的模型滚进列表可见区(这一页没有当前模型就回到顶部)
  useLayoutEffect(() => {
    if (!open) return;
    const sync = () => {
      const listEl = listRef.current;
      if (listEl == null) return;
      if (searching) {
        listEl.scrollTop = 0;
        return;
      }
      const currentRow = listEl.querySelector<HTMLElement>("[data-current-model]");
      if (currentRow != null) scrollChildIntoView(listEl, currentRow);
      else listEl.scrollTop = 0;
    };
    sync();
    const frame = window.requestAnimationFrame(sync);
    return () => window.cancelAnimationFrame(frame);
  }, [open, tab, searching]);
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

  const focusLevels = () => {
    const column = columnRef.current;
    const level =
      column?.querySelector<HTMLElement>(
        '[data-thinking-level][aria-checked="true"]:not(:disabled)',
      ) ?? column?.querySelector<HTMLElement>("[data-thinking-level]:not(:disabled)");
    level?.focus({ preventScroll: true });
    return level != null;
  };

  const select = (row: PickerRow) => {
    // 选完模型不关浮层(接着要调强度),和 Dispatch 一样只在 Esc、点外面或点触发器时才关
    if (row.key !== selectedKey) onChange({ agentId: row.agentId, modelId: row.modelId });
    setPicked({ agentId: row.agentId, modelId: row.modelId });
    window.requestAnimationFrame(focusLevels);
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
          {levelSuffix !== null && (
            <span className={styles.triggerLevel} data-thinking-suffix>
              {levelSuffix}
            </span>
          )}
          {contextSuffix !== null && (
            <span className={styles.triggerLevel} data-context-suffix>
              {contextSuffix}
            </span>
          )}
          <ChevronDown size={13} strokeWidth={1.75} className={styles.triggerChevron} aria-hidden />
        </Button>
      }
    >
      <div
        className={styles.root}
        data-model-picker-content
        data-thinking={thinking !== undefined || undefined}
      >
        {!searching && sidebar.length > 0 && (
          <div
            ref={sidebarRef}
            className={styles.sidebar}
            role="toolbar"
            aria-orientation="vertical"
          >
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
              ref={inputRef}
              autoFocus
              onKeyDown={(event) => {
                // 光标在搜索文字末尾时 → 进右边的档位列(和 Dispatch 一样)
                const input = event.currentTarget;
                if (
                  thinking !== undefined &&
                  event.key === "ArrowRight" &&
                  input.selectionStart === input.value.length &&
                  focusLevels()
                )
                  event.preventDefault();
              }}
            />
          </div>
          <Command.List ref={listRef} className={styles.list}>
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
                  data-current-model={selected || undefined}
                  data-disabled-row={(reason !== null && !selected) || undefined}
                  title={
                    reason ??
                    ([
                      row.description ?? row.modelId ?? "",
                      ...describeModel(row.model, modelTranslate(t)),
                    ]
                      .filter(Boolean)
                      .join("\n") ||
                      undefined)
                  }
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
                  <ModelBadges model={row.model} compact />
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
        {thinking !== undefined && (
          <div ref={columnRef} className={styles.thinking}>
            <ThinkingColumn
              model={columnModel}
              modelLabel={columnLabel}
              level={effectiveThinkingLevel(columnModel, thinking.level)}
              disabled={disabled}
              onPick={thinking.onChange}
              onLeave={() => inputRef.current?.focus()}
              {...(context === undefined
                ? {}
                : {
                    context: {
                      value: effectiveContextWindow(columnModel, context.value),
                      onPick: context.onChange,
                    },
                  })}
            />
          </div>
        )}
      </div>
    </Popover>
  );
}
