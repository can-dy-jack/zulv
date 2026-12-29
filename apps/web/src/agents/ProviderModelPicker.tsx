import type { AgentInfo, AgentList } from "@zulv/contracts";
import { Command } from "cmdk";
import { Check, ChevronDown, ChevronRight, Search, Settings2, Star } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { agentProblem, isPickable } from "./agentChoice.ts";
import { refreshAgents, setModelFavorite } from "./agents.ts";
import { useCommands } from "../commands/registry.ts";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { FusionDialog } from "./FusionDialog.tsx";
import { ModelBadges, describeModel, describePricing, modelTranslate } from "./ModelBadges.tsx";
import {
  effectiveContextWindow,
  effectiveThinkingLevel,
  effectiveSpeed,
  effectiveUltracode,
  fasterSpeedLabel,
  formatTokens,
  modelGroupLabel,
  pricingRowTag,
  selectedModel,
  selectableThinkingLevels,
  thinkingLevelLabel,
} from "./modelInfo.ts";
import { resolveEffortAccent, useAgentEffortVariant } from "./effort/effortPreferences.ts";
import { ThinkingColumn } from "./ThinkingColumn.tsx";
import styles from "./ProviderModelPicker.module.css";
import {
  centeredScrollTop,
  compactAccountLabel,
  FAVORITES_TAB,
  groupHeadings,
  groupSidebarAgents,
  initialTab,
  pickGroupAgent,
  providerGroupKey,
  rowKey,
  searchRows,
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
   * 思考强度并进这个浮层:右边多一列,列出选中模型的档位;有档位时选完模型焦点移到那一列。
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
  /** Ultracode 开关(放在强度那一列里,模型确定能开才出现);要和 `thinking` 一起用。 */
  readonly ultracode?: {
    readonly value: boolean;
    readonly onChange: (on: boolean) => void;
  };
  /** 速度档(放在强度那一列里,模型能选两档以上才出现);要和 `thinking` 一起用。 */
  readonly speed?: {
    /** 线程里已经选的速度档;null = 不去动 agent 自己的设置。 */
    readonly value: string | null;
    readonly onChange: (speed: string | null) => void;
  };
}

/**
 * 输入框里的 Provider + 模型选择:左边一列是收藏和各个 Provider,右边是搜索框和模型列表;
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
  ultracode,
  speed,
}: ProviderModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(FAVORITES_TAB);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState("");
  // 刚点了某个模型、`value` 还没跟上(要等服务端回来)时,右边那列已经按新模型显示
  const [picked, setPicked] = useState<PickerSelection | null>(null);
  // 点了折叠的 Fusion 行:关掉浮层,开弹窗选主模型 + 副模型
  const [fusionRow, setFusionRow] = useState<PickerRow | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const accountBarRef = useRef<HTMLDivElement>(null);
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
  const columnVariant = useAgentEffortVariant(columnAgent?.id);
  const columnAccent = resolveEffortAccent(columnAgent);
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
  // 开着 Ultracode 时触发器上也要看得见(它更耗额度,不能忘了它开着)
  const ultracodeSuffix = effectiveUltracode(
    selectedModel(agents, value),
    ultracode?.value ?? false,
  )
    ? t("ultracode.on")
    : null;
  // 比标准更快的速度档同理
  const speedSuffix = fasterSpeedLabel(selectedModel(agents, value), speed?.value ?? null);
  const triggerTitle = [
    currentAgent?.name,
    currentAgent?.account?.label,
    modelLabel,
    levelSuffix,
    contextSuffix,
    ultracodeSuffix,
    speedSuffix,
  ]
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

  // 打开浮层或切换账号时,把横向账号切换栏滚到当前选中的账号
  useLayoutEffect(() => {
    if (!open || searching) return;
    const bar = accountBarRef.current;
    const activeChip = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (bar == null || activeChip == null) return;
    const bRect = bar.getBoundingClientRect();
    const cRect = activeChip.getBoundingClientRect();
    if (cRect.left < bRect.left) bar.scrollLeft -= bRect.left - cRect.left + 8;
    else if (cRect.right > bRect.right) bar.scrollLeft += cRect.right - bRect.right + 8;
  }, [open, tab, searching]);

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
  // 只有某个 Provider 自己的页才分组;搜索结果和收藏页跨 Provider,不分
  const headings =
    searching || tab === FAVORITES_TAB
      ? new Map<string, string>()
      : groupHeadings(rows, t("model.groupOther"));
  const groups = agents === null ? [] : groupSidebarAgents(agents, currentAgentId);
  const groupByKey = new Map(groups.map((group) => [group.key, group]));
  const siblingsOf = (agent: AgentInfo) => groupByKey.get(providerGroupKey(agent))?.agents ?? [];
  const hasMultipleInstances = (agent: AgentInfo) => siblingsOf(agent).length > 1;
  const activeGroup =
    !searching && tab !== FAVORITES_TAB
      ? groups.find((group) => group.agents.some((agent) => agent.id === tab))
      : undefined;
  const activeTabAgent = activeGroup?.agents.find((agent) => agent.id === tab);
  const selectedKey = value === null ? null : rowKey(value);
  // 折叠的 Fusion 行:当前模型是它里面的某个组合就算选中
  const isSelected = (row: PickerRow): boolean =>
    row.fusion === undefined
      ? row.key === selectedKey
      : value !== null &&
        value.agentId === row.agentId &&
        row.fusion.some((combo) => combo.id === value.modelId);
  // 换了标签或搜索之后,高亮落在当前选中的那项(没有就第一项),方便直接用 ↑↓ ↵
  const activeKey = rows.some((row) => row.key === highlight)
    ? highlight
    : ((rows.find(isSelected) ?? rows[0])?.key ?? "");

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
        return (
          disabledReason?.(row) ??
          (row.model?.requiresPlan === undefined
            ? null
            : t("model.requiresPlan", { plan: row.model.requiresPlan }))
        );
    }
  };

  const focusLevels = () => {
    const column = columnRef.current;
    const level =
      column?.querySelector<HTMLElement>('[role="slider"]:not([aria-disabled="true"])') ??
      column?.querySelector<HTMLElement>(
        '[data-thinking-level][aria-checked="true"]:not(:disabled)',
      ) ??
      column?.querySelector<HTMLElement>("[data-thinking-level]:not(:disabled)");
    level?.focus({ preventScroll: true });
    return level != null;
  };

  const select = (row: PickerRow) => {
    if (row.fusion !== undefined) {
      changeOpen(false);
      window.requestAnimationFrame(() => setFusionRow(row));
      return;
    }
    // 选完模型不关浮层(接着要调强度),只在 Esc、点外面或点触发器时才关
    if (row.key !== selectedKey) onChange({ agentId: row.agentId, modelId: row.modelId });
    setPicked({ agentId: row.agentId, modelId: row.modelId });
    window.requestAnimationFrame(focusLevels);
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={changeOpen}
        trigger={
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || agents === null}
            className={styles.trigger}
            aria-label={t("model.pick")}
            title={triggerTitle === "" ? t("model.pick") : `${triggerTitle} · ${t("model.pick")}`}
            data-model-picker
          >
            {currentAgent !== undefined && <ProviderIcon agent={currentAgent} />}
            {currentAgent !== undefined && hasMultipleInstances(currentAgent) && (
              <span
                className={styles.triggerAccount}
                data-picker-account
                style={
                  currentAgent.color === undefined
                    ? undefined
                    : ({ "--chip-color": currentAgent.color } as CSSProperties)
                }
              >
                {currentAgent.color !== undefined && (
                  <span className={styles.colorDot} aria-hidden />
                )}
                <span className={styles.triggerAccountText}>
                  {compactAccountLabel(currentAgent, siblingsOf(currentAgent))}
                </span>
              </span>
            )}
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
            {ultracodeSuffix !== null && (
              <span className={styles.triggerLevel} data-ultracode-suffix>
                {ultracodeSuffix}
              </span>
            )}
            {speedSuffix !== null && (
              <span className={styles.triggerLevel} data-speed-suffix>
                {speedSuffix}
              </span>
            )}
            <ChevronDown
              size={13}
              strokeWidth={1.75}
              className={styles.triggerChevron}
              aria-hidden
            />
          </Button>
        }
      >
        <div
          className={styles.root}
          data-model-picker-content
          data-thinking={thinking !== undefined || undefined}
        >
          {!searching && groups.length > 0 && (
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
              {groups.map((group) => {
                const target = pickGroupAgent(group, currentAgentId);
                const usable = group.agents.some(
                  (agent) => isPickable(agent) || agent.id === currentAgentId,
                );
                const active = activeGroup?.key === group.key;
                const multi = group.agents.length > 1;
                const problem = agentProblem(target);
                const tooltip = multi
                  ? `${group.primary.name} (${t("model.accountCount", { count: group.agents.length })})`
                  : problem === null
                    ? target.account === undefined
                      ? target.name
                      : `${target.name} · ${target.account.label}`
                    : t(PROBLEM_TOOLTIP[problem], { name: target.name });
                return (
                  <Tooltip
                    key={group.key}
                    side="left"
                    sideOffset={8}
                    delayDuration={150}
                    trigger={
                      <span className={styles.tabWrap} data-disabled={!usable || undefined}>
                        <button
                          type="button"
                          className={styles.tab}
                          aria-pressed={active}
                          aria-label={tooltip}
                          disabled={!usable}
                          data-provider-tab={group.primary.id}
                          onClick={() => {
                            if (!active) setTab(target.id);
                          }}
                        >
                          <ProviderIcon agent={group.primary} size="md" />
                          {multi && (
                            <span className={styles.tabCount} aria-hidden>
                              {group.agents.length}
                            </span>
                          )}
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
                  // 光标在搜索文字末尾时 → 进右边的档位列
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
            {activeGroup !== undefined && activeGroup.agents.length > 1 ? (
              <div
                ref={accountBarRef}
                className={styles.accountBar}
                role="tablist"
                aria-label={t("model.accounts")}
                data-account-switcher
                onWheel={(event) => {
                  // 滚轮上下滚动转为横向滚动,方便账号多时直接浏览
                  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
                  const el = event.currentTarget;
                  if (el.scrollWidth <= el.clientWidth) return;
                  event.preventDefault();
                  el.scrollLeft += event.deltaY;
                }}
              >
                {activeGroup.agents.map((agent) => {
                  const problem = agentProblem(agent);
                  const usable = isPickable(agent) || agent.id === currentAgentId;
                  const duplicateName =
                    activeGroup.agents.filter((candidate) => candidate.name === agent.name).length >
                    1;
                  // 优先显示实例名;如果多个实例同名(如都叫 Codex),退回账号邮箱或实例 ID,绝不重复显示相同的名字
                  const primaryLabel = duplicateName
                    ? (agent.account?.label ?? agent.id)
                    : agent.name;
                  const subLabel =
                    agent.account !== undefined && agent.account.label !== primaryLabel
                      ? agent.account.label
                      : undefined;
                  const planLabel = agent.account?.detail;
                  const tone = problem === "disabled" ? "off" : problem === null ? "ok" : "warn";
                  const chipTitle =
                    problem !== null
                      ? t(PROBLEM_TOOLTIP[problem], { name: agent.name })
                      : [agent.name, agent.account?.label, planLabel].filter(Boolean).join(" · ");
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === agent.id}
                      disabled={!usable}
                      className={styles.accountChip}
                      style={
                        agent.color === undefined
                          ? undefined
                          : ({ "--chip-color": agent.color } as CSSProperties)
                      }
                      title={chipTitle}
                      data-account-chip={agent.id}
                      onClick={() => setTab(agent.id)}
                    >
                      <span
                        className={styles.accountDot}
                        data-tone={tone}
                        data-colored={(tone === "ok" && agent.color !== undefined) || undefined}
                        aria-hidden
                      />
                      <span className={styles.accountChipBody}>
                        <span className={styles.accountChipTop}>
                          <span className={styles.accountChipName}>{primaryLabel}</span>
                          {planLabel !== undefined && (
                            <span className={styles.accountChipPlan}>{planLabel}</span>
                          )}
                        </span>
                        {subLabel !== undefined && (
                          <span className={styles.accountChipSub}>{subLabel}</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              activeTabAgent !== undefined &&
              activeTabAgent.account !== undefined && (
                <div className={styles.tabHeader}>
                  <span className={styles.tabHeaderName}>{activeTabAgent.name}</span>
                  <span className={styles.tabHeaderAccount}>
                    {activeTabAgent.account.detail === undefined
                      ? activeTabAgent.account.label
                      : `${activeTabAgent.account.label} (${activeTabAgent.account.detail})`}
                  </span>
                </div>
              )
            )}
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
                const selected = isSelected(row);
                const heading = headings.get(row.key);
                const fusionPick = row.fusion?.find((combo) => combo.id === value?.modelId);
                const priceTag = pricingRowTag(row.model);
                return (
                  <Fragment key={row.key}>
                    {heading !== undefined && (
                      <div className={styles.groupLabel} role="presentation" data-model-group>
                        {modelGroupLabel(heading, t)}
                      </div>
                    )}
                    <Command.Item
                      value={row.key}
                      className={styles.row}
                      disabled={reason !== null && !selected}
                      data-current-model={selected || undefined}
                      data-disabled-row={(reason !== null && !selected) || undefined}
                      title={
                        reason ??
                        (row.fusion !== undefined
                          ? t("model.fusion.pick")
                          : [
                              row.description ?? row.modelId ?? "",
                              ...describeModel(row.model, modelTranslate(t)),
                            ]
                              .filter(Boolean)
                              .join("\n") || undefined)
                      }
                      onSelect={() => select(row)}
                    >
                      <ProviderIcon agent={row.agent} />
                      <span className={styles.name}>
                        {row.name ?? t("model.default")}
                        <span className={styles.srOnly}>, {row.agent.name}</span>
                      </span>
                      {row.model?.free === true && (
                        <span
                          className={styles.tag}
                          data-cost-tier="free"
                          title={
                            describePricing(row.model, modelTranslate(t)).join("\n") || undefined
                          }
                        >
                          {t("model.free")}
                        </span>
                      )}
                      {row.model?.extraCost === true && (
                        <span
                          className={styles.tag}
                          data-cost-tier="extra"
                          title={
                            describePricing(row.model, modelTranslate(t)).join("\n") || undefined
                          }
                        >
                          {t("model.extraCost")}
                        </span>
                      )}
                      {priceTag !== null && (
                        <span
                          className={styles.tag}
                          data-cost-tier={priceTag.tier}
                          title={
                            describePricing(row.model, modelTranslate(t)).join("\n") || undefined
                          }
                        >
                          {priceTag.label}
                        </span>
                      )}
                      {row.model?.allowance !== undefined && (
                        <span
                          className={styles.tag}
                          data-cost-tier={
                            row.model.allowance.level === "heavy"
                              ? "high"
                              : row.model.allowance.level === "light"
                                ? "low"
                                : "medium"
                          }
                          title={[
                            t("model.allowanceHint", {
                              requests: row.model.allowance.requestsPer5h.toLocaleString(),
                            }),
                            ...describePricing(row.model, modelTranslate(t)),
                          ].join("\n")}
                        >
                          {t(`model.allowance.${row.model.allowance.level}`)}
                        </span>
                      )}
                      {row.model?.requiresPlan !== undefined && (
                        <span className={styles.tag}>
                          {t("model.requiresPlanTag", { plan: row.model.requiresPlan })}
                        </span>
                      )}
                      {selected && (
                        <Check size={14} strokeWidth={2} className={styles.check} aria-hidden />
                      )}
                      {row.name === null && (
                        <span className={styles.detail}>{t("model.defaultDetail")}</span>
                      )}
                      {row.fusion !== undefined && (
                        <span className={styles.detail}>
                          {fusionPick === undefined
                            ? t("model.fusion.count", { count: row.fusion.length })
                            : `${fusionPick.fusion.main} + ${fusionPick.fusion.sidekick}`}
                        </span>
                      )}
                      {(searching || tab === FAVORITES_TAB) && hasMultipleInstances(row.agent) && (
                        <span
                          className={styles.accountTag}
                          style={
                            row.agent.color === undefined
                              ? undefined
                              : ({ "--chip-color": row.agent.color } as CSSProperties)
                          }
                          title={[row.agent.name, row.agent.account?.label]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          {row.agent.color !== undefined && (
                            <span className={styles.colorDot} aria-hidden />
                          )}
                          <span className={styles.accountTagText}>
                            {compactAccountLabel(row.agent, siblingsOf(row.agent))}
                          </span>
                        </span>
                      )}
                      <ModelBadges model={row.model} compact />
                      {row.fusion !== undefined && (
                        <ChevronRight
                          size={14}
                          strokeWidth={1.75}
                          className={styles.fusionArrow}
                          aria-hidden
                        />
                      )}
                      {canFavorite && row.modelId !== null && row.fusion === undefined && (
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
                  </Fragment>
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
                variant={columnVariant}
                accentColor={columnAccent}
                scaleModels={columnAgent?.models}
                {...(context === undefined
                  ? {}
                  : {
                      context: {
                        value: effectiveContextWindow(columnModel, context.value),
                        onPick: context.onChange,
                      },
                    })}
                {...(ultracode === undefined
                  ? {}
                  : {
                      ultracode: {
                        value: effectiveUltracode(columnModel, ultracode.value),
                        onChange: ultracode.onChange,
                      },
                    })}
                {...(speed === undefined
                  ? {}
                  : {
                      speed: {
                        value: effectiveSpeed(columnModel, speed.value),
                        onPick: speed.onChange,
                      },
                    })}
              />
            </div>
          )}
        </div>
      </Popover>
      {fusionRow?.fusion !== undefined && (
        <FusionDialog
          open
          combos={fusionRow.fusion}
          currentModelId={value?.agentId === fusionRow.agentId ? value.modelId : null}
          onOpenChange={(next) => !next && setFusionRow(null)}
          onPick={(model) => {
            if (value?.agentId !== fusionRow.agentId || value.modelId !== model.id)
              onChange({ agentId: fusionRow.agentId, modelId: model.id });
            setFusionRow(null);
          }}
        />
      )}
    </>
  );
}
