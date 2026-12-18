import type {
  AgentInfo,
  AgentKind,
  AgentModel,
  AgentModelState,
  AgentProfile,
  ProbeResult,
} from "@zulv/contracts";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  checkAgents,
  fetchAgentModels,
  getAgentModels,
  getAgentEnv,
  probeAgent,
  removeAgent,
  reorderAgents,
  saveAgent,
  setAgentColor,
  setAgentIcon,
  setAgentEnabled,
  setAgentEnv,
  setAgentProfile,
  setModelFavorite,
  updateAgentModels,
  useAgents,
} from "../agents/agents.ts";
import { agentProblem } from "../agents/agentChoice.ts";
import {
  DEFAULT_EFFORT_VARIANT,
  isEffortSliderVariant,
  resolveEffortAccentInfo,
  setAgentEffortVariant,
  useStoredAgentEffortVariant,
} from "../agents/effort/effortPreferences.ts";
import { EffortSlider } from "../agents/effort/EffortSlider.tsx";
import { EFFORT_VARIANTS } from "../agents/effort/types.ts";
import { ModelBadges, describePricing, modelTranslate } from "../agents/ModelBadges.tsx";
import { pricingRowTag } from "../agents/modelInfo.ts";
import { FUSION_LABEL, isFusionModel } from "../agents/fusion.ts";
import { clusterByGroup, modelHeadings, sameModelGroup } from "../agents/modelGroups.ts";
import { useServerInfo } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
import { SortableItem, SortableList } from "../ui/Sortable.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./AgentsPage.module.css";
import { AddProviderDialog, type AddProviderTarget } from "./AddProviderDialog.tsx";
import { AgentAuthSection } from "./AgentAuthSection.tsx";
import { CustomModelForm } from "./CustomModelForm.tsx";
import { ownModel } from "./customModel.ts";
import {
  envFromRows,
  envRows,
  profileEquals,
  validateProfile,
  type EnvRow,
} from "./addProvider.ts";
import { EnvEditor } from "./EnvEditor.tsx";
import { InstallRow } from "./InstallRow.tsx";
import { IconPicker } from "./IconPicker.tsx";
import { InstanceColorPicker } from "./InstanceColorPicker.tsx";
import { openSettings } from "./openSettings.ts";
import { ProfileEditor } from "./ProfileEditor.tsx";
import { SettingsRow } from "./primitives.tsx";

interface AgentFormProps {
  readonly initial: AgentInfo;
  readonly onDone: () => void;
}

/** 修改实例:名字和启动命令(基于内置预设的实例命令跟着预设走,只能改名字)。 */
function AgentForm({ initial, onDone }: AgentFormProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial.name);
  const [command, setCommand] = useState(initial.command.join(" "));
  const kind: AgentKind = initial.kind;
  const nameOnly = initial.source !== "command";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      await saveAgent({ agentId: initial.id, name, kind, command });
      onDone();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <input
        aria-label={t("agents.name")}
        placeholder={t("agents.namePlaceholder")}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      {!nameOnly && (
        <input
          aria-label={t("agents.command")}
          placeholder={t(
            kind === "pi" ? "agents.commandPlaceholderPi" : "agents.commandPlaceholder",
          )}
          value={command}
          onChange={(event) => setCommand(event.target.value)}
        />
      )}
      <div className={styles.actions}>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={busy || name.trim() === "" || (!nameOnly && command.trim() === "")}
        >
          {t("agents.save")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t("common.cancel")}
        </Button>
      </div>
      {error !== null && <div className="form-error">{error}</div>}
    </form>
  );
}

const FILTER_THRESHOLD = 8;

/** 套餐下拉里"不限制"那一项的值(下拉不允许空串)。 */
const NO_PLAN = "none";

type ModelGroup = "favorite" | "visible" | "hidden";

interface ModelRowProps {
  readonly model: AgentModel;
  readonly custom: boolean;
  readonly hidden: boolean;
  readonly favorite: boolean;
  /** 能不能往上/往下挪;null = 现在不能手动排(筛选中,或隐藏的)。 */
  readonly move: { readonly up: boolean; readonly down: boolean } | null;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onToggleFavorite: () => void;
  readonly onSetHidden: (hidden: boolean) => void;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}

/** 一个模型:星标收藏、名字和 id、手动添加的可删除,开关决定它出不出现在选择器里。 */
function ModelRow({
  model,
  custom,
  hidden,
  favorite,
  move,
  onMove,
  onToggleFavorite,
  onSetHidden,
  onEdit,
  onRemove,
}: ModelRowProps) {
  const { t } = useTranslation();
  return (
    <div
      className={styles.modelRow}
      data-hidden={hidden || undefined}
      data-locked={model.requiresPlan !== undefined || undefined}
      data-model-id={model.id}
    >
      <Button
        variant="ghost"
        size="xs"
        icon
        aria-label={
          favorite
            ? t("agents.models.unfavoriteNamed", { name: model.name })
            : t("agents.models.favoriteNamed", { name: model.name })
        }
        title={favorite ? t("model.unfavorite") : t("model.favorite")}
        onClick={onToggleFavorite}
      >
        <Star
          size={12}
          strokeWidth={1.75}
          fill={favorite ? "currentColor" : "none"}
          className={favorite ? styles.starred : undefined}
          aria-hidden
        />
      </Button>
      <span className={styles.modelText} title={model.description ?? model.id}>
        <span className={styles.modelName}>{model.name}</span>
        {model.name !== model.id && <code className={styles.modelId}>{model.id}</code>}
        {custom && <span className={styles.modelTag}>{t("agents.models.custom")}</span>}
        {model.free === true && (
          <span
            className={styles.modelTag}
            data-cost-tier="free"
            title={describePricing(model, modelTranslate(t)).join("\n") || undefined}
          >
            {t("model.free")}
          </span>
        )}
        {(() => {
          const priceTag = pricingRowTag(model);
          return priceTag === null ? null : (
            <span
              className={styles.modelTag}
              data-cost-tier={priceTag.tier}
              title={describePricing(model, modelTranslate(t)).join("\n") || undefined}
            >
              {priceTag.label}
            </span>
          );
        })()}
        {model.allowance !== undefined && (
          <span
            className={styles.modelTag}
            data-cost-tier={
              model.allowance.level === "heavy"
                ? "high"
                : model.allowance.level === "light"
                  ? "low"
                  : "medium"
            }
            title={[
              t("model.allowanceHint", {
                requests: model.allowance.requestsPer5h.toLocaleString(),
              }),
              ...describePricing(model, modelTranslate(t)),
            ].join("\n")}
          >
            {t(`model.allowance.${model.allowance.level}`)}
          </span>
        )}
        {model.requiresPlan !== undefined && (
          <span
            className={styles.modelTag}
            title={t("model.requiresPlan", { plan: model.requiresPlan })}
          >
            {t("model.requiresPlanTag", { plan: model.requiresPlan })}
          </span>
        )}
      </span>
      <ModelBadges model={model} />
      {move !== null && (
        <>
          <Button
            variant="ghost"
            size="xs"
            icon
            disabled={!move.up}
            aria-label={t("agents.models.moveUpNamed", { name: model.name })}
            title={t("agents.models.moveUp")}
            data-move="up"
            onClick={() => onMove(-1)}
          >
            <ArrowUp size={12} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            disabled={!move.down}
            aria-label={t("agents.models.moveDownNamed", { name: model.name })}
            title={t("agents.models.moveDown")}
            data-move="down"
            onClick={() => onMove(1)}
          >
            <ArrowDown size={12} strokeWidth={1.75} aria-hidden />
          </Button>
        </>
      )}
      {custom && (
        <>
          <Button
            variant="ghost"
            size="xs"
            icon
            data-edit-model
            aria-label={t("agents.models.editNamed", { name: model.id })}
            title={t("agents.models.edit")}
            onClick={onEdit}
          >
            <Pencil size={12} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("agents.models.removeNamed", { name: model.id })}
            title={t("agents.models.remove")}
            onClick={onRemove}
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </Button>
        </>
      )}
      <Switch
        size="sm"
        checked={!hidden}
        disabled={custom}
        aria-label={t("agents.models.showNamed", { name: model.name })}
        title={
          custom
            ? t("agents.models.customAlwaysShown")
            : hidden
              ? t("agents.models.hiddenFromPicker")
              : t("agents.models.shownInPicker")
        }
        onCheckedChange={(checked) => onSetHidden(!checked)}
      />
    </div>
  );
}

/**
 * 一个 Provider 的模型:读到的模型默认就出现在对话的选择器里,开关可以隐藏;
 * 清单里没有的可以手动添加(总是显示);星标收藏的排在前面。清单只在点"读取模型"时才向 Provider 要,
 * 唯一的例外是刚通过"添加 Provider"向导加的那个:向导关掉、装好且没确认过未登录之后,自动读一次(`autoFetch`)。
 */
function ModelsSection({
  agent,
  autoFetch = false,
  onAutoFetched,
}: {
  readonly agent: AgentInfo;
  /** 刚添加的 Provider:条件满足时自动读一次清单,只试一次。 */
  readonly autoFetch?: boolean;
  readonly onAutoFetched?: () => void;
}) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const [state, setState] = useState<AgentModelState | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [fusionOpen, setFusionOpen] = useState(false);

  useEffect(() => {
    let current = true;
    setState(null);
    setEditing(null);
    setAdding(false);
    getAgentModels(agent.id).then(
      (next) => current && setState(next),
      (reason: unknown) => current && setError(errorText(reason)),
    );
    return () => {
      current = false;
    };
  }, [agent.id]);

  const run = (task: Promise<AgentModelState>) => {
    setError(null);
    task.then(setState, (reason: unknown) => setError(errorText(reason)));
  };

  const fetched = state?.fetched ?? null;
  const reported = fetched?.models ?? [];
  const reportedIds = new Set(reported.map((model) => model.id));
  const customModels = (state?.custom ?? []).filter((model) => !reportedIds.has(model.id));
  const customIds = new Set(customModels.map((model) => model.id));
  const hidden = new Set(state?.hidden ?? []);
  const favorites = new Set(state?.favorites ?? []);
  // 手动排过的在前,没排过的跟在后面,保持清单里的先后;同一组的再排到一起(选择器里就是这个顺序)
  const rank = new Map((state?.order ?? []).map((id, index) => [id, index]));
  const all = clusterByGroup(
    [...reported, ...customModels]
      .map((model, index) => ({ model, index }))
      .sort(
        (a, b) =>
          (rank.get(a.model.id) ?? Infinity) - (rank.get(b.model.id) ?? Infinity) ||
          a.index - b.index,
      )
      .map(({ model }) => model),
  );
  const groupOf = (model: AgentModel): ModelGroup =>
    favorites.has(model.id)
      ? "favorite"
      : !customIds.has(model.id) && hidden.has(model.id)
        ? "hidden"
        : "visible";
  const order: ReadonlyArray<ModelGroup> = ["favorite", "visible", "hidden"];
  const needle = filter.trim().toLowerCase();
  const matchesNeedle = (model: AgentModel) =>
    needle === "" ||
    model.name.toLowerCase().includes(needle) ||
    model.id.toLowerCase().includes(needle);
  // Fusion 的组合(主模型 + 副模型)多到成百上千,折成一行,点开才看;其余的照常分段
  const fusionModels = all.filter((model) => isFusionModel(model));
  const listed = all.filter((model) => !isFusionModel(model));
  const display = listed
    .filter(matchesNeedle)
    .map((model) => ({ model, group: groupOf(model) }))
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const favoriteCount = all.filter((model) => favorites.has(model.id)).length;
  const hiddenCount = reported.filter((model) => hidden.has(model.id)).length;
  const allHidden = reported.length > 0 && hiddenCount === reported.length;
  // 显示出来的有几个组;不止一个时才需要分组标签
  const groupsShown = new Set(display.map((entry) => entry.group)).size;
  // 模型自己的分组(供应商):只给"全部"这一段加标题,和选择器里 Provider 页的分段一致
  const providerHeadings = modelHeadings(
    display.filter((entry) => entry.group === "visible").map((entry) => entry.model),
    t("model.groupOther"),
  );

  // 只在同一组里挪(收藏 / 全部),而且只在同一个供应商分组里挪(跨分组选择器里会被重新排到一起);
  // 和相邻的一项互换位置,写成完整的顺序
  const move = (modelId: string, direction: -1 | 1) => {
    const current = all.find((model) => model.id === modelId)!;
    const group = groupOf(current);
    const peers = listed.filter(
      (model) => groupOf(model) === group && sameModelGroup(model, current),
    );
    const at = peers.findIndex((model) => model.id === modelId);
    const other = peers[at + direction];
    if (other === undefined) return;
    const ids = all.map((model) => model.id);
    const a = ids.indexOf(modelId);
    const b = ids.indexOf(other.id);
    [ids[a], ids[b]] = [ids[b]!, ids[a]!];
    run(updateAgentModels(agent.id, { order: ids }));
  };
  const setHidden = (modelId: string, hide: boolean) =>
    run(
      updateAgentModels(agent.id, {
        hidden: hide ? [...hidden, modelId] : [...hidden].filter((id) => id !== modelId),
      }),
    );
  const fusionIds = new Set(fusionModels.map((model) => model.id));
  const fusionHiddenCount = fusionModels.filter((model) => hidden.has(model.id)).length;
  // 开关表示"选择器里有没有 Fusion":一个组合都不显示才是关
  const fusionShown = fusionModels.length > 0 && fusionHiddenCount < fusionModels.length;
  const setFusionHidden = (hide: boolean) =>
    run(
      updateAgentModels(agent.id, {
        hidden: hide
          ? [...new Set([...hidden, ...fusionIds])]
          : [...hidden].filter((id) => !fusionIds.has(id)),
      }),
    );
  const toggleAll = () =>
    run(
      updateAgentModels(agent.id, {
        hidden: allHidden
          ? [...hidden].filter((id) => !reportedIds.has(id))
          : [...new Set([...hidden, ...reported.map((model) => model.id)])],
      }),
    );
  // 存回去的是手动填的部分:别把模型库估算出来的字段当成用户填的固化下来
  const saveCustom = (next: ReadonlyArray<AgentModel>) =>
    run(updateAgentModels(agent.id, { custom: next.map(ownModel) }));
  const addCustom = (model: AgentModel) => {
    if (reportedIds.has(model.id) || customIds.has(model.id)) {
      setError(t("agents.models.duplicate"));
      return;
    }
    setAdding(false);
    saveCustom([...customModels, model]);
  };
  const editCustom = (model: AgentModel) => {
    setEditing(null);
    saveCustom(customModels.map((entry) => (entry.id === model.id ? model : entry)));
  };
  const fetchModels = () => {
    setFetching(true);
    setError(null);
    fetchAgentModels(agent.id)
      .then(setState, (reason: unknown) => setError(errorText(reason)))
      .finally(() => setFetching(false));
  };

  const autoFetched = useRef(false);
  const canAutoFetch =
    autoFetch &&
    !autoFetched.current &&
    !fetching &&
    state !== null &&
    state.fetched === null &&
    agent.installed &&
    agent.auth !== "unauthenticated";
  useEffect(() => {
    if (!canAutoFetch) return;
    autoFetched.current = true;
    fetchModels();
    onAutoFetched?.();
  });
  const groupLabel: Record<ModelGroup, string> = {
    favorite: t("agents.models.groupFavorites"),
    visible: t("agents.models.groupAll"),
    hidden: t("agents.models.groupHidden"),
  };

  // 折叠的 Fusion:一行带整体显示开关,展开后按主模型分段列出每个组合(筛选时自动展开,只留命中的)
  const fusionList = fusionModels.filter(matchesNeedle);
  const fusionExpanded = fusionOpen || needle !== "";
  const fusionHeadings = modelHeadings(
    fusionList.map((model) => ({ id: model.id, group: model.fusion?.main })),
    t("model.groupOther"),
  );
  // Fusion 属于哪个组(Devin 是 Cognition):行放在"全部"里那一组最后一个模型的下面;
  // 那一组在"全部"里一个模型都没有时,自己带一个组标题放在最后
  const fusionGroup = fusionModels[0]?.group;
  const fusionAnchor =
    fusionGroup === undefined
      ? undefined
      : display
          .filter((entry) => entry.group === "visible" && entry.model.group === fusionGroup)
          .at(-1)?.model.id;
  const fusionBlockOf = (withHeading: boolean) =>
    fusionList.length === 0 ? null : (
      <div data-fusion-models>
        {withHeading && (
          <div className={styles.providerLabel} data-model-group>
            {fusionGroup ?? FUSION_LABEL}
          </div>
        )}
        <div className={styles.modelRow} data-fusion-row>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-expanded={fusionExpanded}
            aria-label={
              fusionExpanded ? t("agents.models.fusionCollapse") : t("agents.models.fusionExpand")
            }
            title={
              fusionExpanded ? t("agents.models.fusionCollapse") : t("agents.models.fusionExpand")
            }
            disabled={needle !== ""}
            onClick={() => setFusionOpen(!fusionOpen)}
          >
            {fusionExpanded ? (
              <ChevronDown size={12} strokeWidth={1.75} aria-hidden />
            ) : (
              <ChevronRight size={12} strokeWidth={1.75} aria-hidden />
            )}
          </Button>
          <span className={styles.modelText}>
            <span className={styles.modelName}>{FUSION_LABEL}</span>
            <span className={styles.modelSummary}>
              {t("agents.models.fusionSummary", { count: fusionModels.length })}
            </span>
            {fusionHiddenCount > 0 && (
              <span className={styles.modelTag}>
                {t("agents.models.hiddenCount", { count: fusionHiddenCount })}
              </span>
            )}
          </span>
          <Switch
            size="sm"
            checked={fusionShown}
            aria-label={t("agents.models.fusionShown")}
            title={
              fusionShown ? t("agents.models.shownInPicker") : t("agents.models.hiddenFromPicker")
            }
            onCheckedChange={(checked) => setFusionHidden(!checked)}
          />
        </div>
        {fusionExpanded &&
          fusionList.map((model) => (
            <div key={model.id} className={styles.fusionChild}>
              {fusionHeadings.get(model.id) !== undefined && (
                <div className={styles.providerLabel} data-model-group>
                  {fusionHeadings.get(model.id)}
                </div>
              )}
              <ModelRow
                model={model}
                custom={false}
                hidden={hidden.has(model.id)}
                favorite={favorites.has(model.id)}
                move={null}
                onMove={() => {}}
                onToggleFavorite={() =>
                  run(setModelFavorite(agent.id, model.id, !favorites.has(model.id)))
                }
                onSetHidden={(hide) => setHidden(model.id, hide)}
                onEdit={() => {}}
                onRemove={() => {}}
              />
            </div>
          ))}
      </div>
    );

  const fusionBlock = fusionBlockOf(display.length > 0 && fusionAnchor === undefined);
  const fusionInline = fusionAnchor === undefined ? null : fusionBlockOf(false);

  return (
    <section className={styles.detailSection}>
      <h4 className={styles.detailSectionTitle}>{t("agents.models.title")}</h4>
      <div className={styles.models}>
        <div className={styles.modelsHint}>{t("agents.models.hint")}</div>
        {state?.plans !== undefined && (
          <SettingsRow
            title={t("agents.models.plan")}
            description={t("agents.models.planHint")}
            control={
              <Select
                value={state.plan ?? NO_PLAN}
                options={[
                  { value: NO_PLAN, label: t("agents.models.planNone") },
                  ...state.plans.map((plan) => ({ value: plan.id, label: plan.label })),
                ]}
                label={t("agents.models.plan")}
                onChange={(next) =>
                  run(updateAgentModels(agent.id, { plan: next === NO_PLAN ? null : next }))
                }
              />
            }
          />
        )}
        <div className={styles.modelsFetch}>
          <Button size="sm" onClick={fetchModels} disabled={fetching || !agent.installed}>
            <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
            {fetching
              ? t("agents.models.fetching")
              : fetched === null
                ? t("agents.models.fetch")
                : t("agents.models.refetch")}
          </Button>
          <span className={styles.modelsStatus}>
            {fetched === null
              ? t("agents.models.neverFetched")
              : t("agents.models.fetchedAt", { time: formatDateTime(fetched.fetchedAt) })}
          </span>
        </div>
        <div className={styles.modelsTools}>
          {all.length > FILTER_THRESHOLD && (
            <input
              className={styles.filter}
              aria-label={t("agents.models.filter")}
              placeholder={t("agents.models.filter")}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && filter !== "") {
                  event.stopPropagation();
                  setFilter("");
                }
              }}
            />
          )}
          <span className={styles.modelsCount}>
            {[
              t("agents.models.count", { count: all.length }),
              ...(favoriteCount > 0
                ? [t("agents.models.favoriteCount", { count: favoriteCount })]
                : []),
              ...(hiddenCount > 0 ? [t("agents.models.hiddenCount", { count: hiddenCount })] : []),
            ].join(" · ")}
          </span>
          {reported.length > 0 && (
            <Button size="xs" variant="ghost" onClick={toggleAll}>
              {allHidden ? t("agents.models.showAll") : t("agents.models.hideAll")}
            </Button>
          )}
          {!adding && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setEditing(null);
                setAdding(true);
              }}
            >
              <Plus size={12} strokeWidth={1.75} aria-hidden />
              {t("agents.models.addCustom")}
            </Button>
          )}
        </div>
        <div className={styles.modelList}>
          {state === null ? (
            <div className={styles.modelsEmpty}>{t("common.loading")}</div>
          ) : display.length === 0 && fusionBlock === null ? (
            <div className={styles.modelsEmpty}>
              {needle !== "" ? t("agents.models.noMatch") : t("agents.models.empty")}
            </div>
          ) : (
            <>
              {display.map(({ model, group }, index) => {
                const peers = display.filter(
                  (entry) => entry.group === group && sameModelGroup(entry.model, model),
                );
                const at = peers.findIndex((entry) => entry.model.id === model.id);
                const providerHeading = providerHeadings.get(model.id);
                return (
                  <div key={model.id}>
                    {(index === 0 || display[index - 1]!.group !== group) && groupsShown > 1 && (
                      <div className={styles.groupLabel}>{groupLabel[group]}</div>
                    )}
                    {providerHeading !== undefined && (
                      <div className={styles.providerLabel} data-model-group>
                        {providerHeading}
                      </div>
                    )}
                    {editing === model.id && customIds.has(model.id) ? (
                      <div className={styles.modelEdit}>
                        <CustomModelForm
                          initial={model}
                          onSubmit={editCustom}
                          onCancel={() => setEditing(null)}
                        />
                      </div>
                    ) : (
                      <ModelRow
                        model={model}
                        custom={customIds.has(model.id)}
                        hidden={!customIds.has(model.id) && hidden.has(model.id)}
                        favorite={favorites.has(model.id)}
                        move={
                          needle !== "" || group === "hidden"
                            ? null
                            : { up: at > 0, down: at < peers.length - 1 }
                        }
                        onMove={(direction) => move(model.id, direction)}
                        onToggleFavorite={() =>
                          run(setModelFavorite(agent.id, model.id, !favorites.has(model.id)))
                        }
                        onSetHidden={(hide) => setHidden(model.id, hide)}
                        onEdit={() => {
                          setAdding(false);
                          setError(null);
                          setEditing(model.id);
                        }}
                        onRemove={() =>
                          saveCustom(customModels.filter((entry) => entry.id !== model.id))
                        }
                      />
                    )}
                    {model.id === fusionAnchor && fusionInline}
                  </div>
                );
              })}
              {fusionAnchor === undefined && fusionBlock}
            </>
          )}
        </div>
        {adding && <CustomModelForm onSubmit={addCustom} onCancel={() => setAdding(false)} />}
        {error !== null && <div className="form-error">{error}</div>}
      </div>
    </section>
  );
}

type Status = { readonly tone: "ok" | "warn" | "off"; readonly text: string };

function useStatus(agent: AgentInfo): Status {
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

function StatusDot({ tone }: { readonly tone: Status["tone"] }) {
  return <span className={styles.dot} data-tone={tone} aria-hidden />;
}

interface ListRowProps {
  readonly agent: AgentInfo;
  readonly isDefault: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
}

const formatAccount = (agent: AgentInfo): string | null =>
  agent.account === undefined
    ? null
    : agent.account.detail === undefined
      ? agent.account.label
      : `${agent.account.label} (${agent.account.detail})`;

/** 左侧列表的一行:点击看详情,右边的开关启用/关闭。 */
function ListRow({ agent, isDefault, selected, onSelect }: ListRowProps) {
  const { t } = useTranslation();
  const status = useStatus(agent);
  const [error, setError] = useState<string | null>(null);
  const accountFull = formatAccount(agent);
  // 正常已登录时直接把账号邮箱/用户名放在状态行(不拼冗长的"可用 · "),窄侧栏也能一眼认出是哪个号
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
        <ProviderIcon agent={agent} size="md" />
      </span>
      <span className={styles.listText}>
        <span className={styles.listName}>
          <span className={styles.listNameText}>{agent.name}</span>
          {isDefault && <span className={styles.badge}>{t("agents.default")}</span>}
        </span>
        <span className={styles.listStatus} title={statusTitle}>
          <StatusDot tone={status.tone} />
          {statusLine}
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

/** 账号配置目录隔离:支持自动隔离的 Provider 可直接切换目录策略,不需要手填底层环境变量。 */
function ProfileSection({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const isExtra = !agent.builtin && agent.source !== "command";
  const supported = agent.isolation?.supported === true;
  const savedProfile: AgentProfile = {
    mode: agent.profile?.mode ?? "default",
    ...(agent.profile?.path === undefined ? {} : { path: agent.profile.path }),
    ...(agent.profile?.shareConfig === undefined ? {} : { shareConfig: agent.profile.shareConfig }),
  };
  const [draft, setDraft] = useState<AgentProfile>(savedProfile);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(savedProfile);
    setAttempted(false);
    setSaved(false);
    setError(null);
  }, [agent.id, agent.profile?.mode, agent.profile?.path, agent.profile?.shareConfig]);

  if (!supported && !isExtra) return null;

  const problem = validateProfile(draft);
  const dirty = !profileEquals(draft, savedProfile);

  const save = async () => {
    setAttempted(true);
    setError(null);
    if (problem !== null) return;
    setBusy(true);
    try {
      await setAgentProfile(agent.id, draft);
      setSaved(true);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsRow title={t("agents.profile.title")} description={t("agents.profile.hint")}>
      <div className={styles.envBody}>
        <ProfileEditor
          isolation={agent.isolation}
          value={draft}
          onChange={(next) => {
            setDraft(next);
            setSaved(false);
            setError(null);
          }}
          allowManaged={!agent.builtin}
          isExtraInstance={isExtra}
          {...(agent.profile?.resolvedPath === undefined
            ? {}
            : { resolvedPath: agent.profile.resolvedPath })}
          problem={problem}
          showProblem={attempted}
          disabled={busy}
        />
        {supported && (
          <div className={styles.actions}>
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !dirty}
              onClick={() => void save()}
            >
              {t("agents.save")}
            </Button>
            {saved && <span className={styles.modelsStatus}>{t("agents.profile.saved")}</span>}
          </div>
        )}
        {error !== null && <div className="form-error">{error}</div>}
      </div>
    </SettingsRow>
  );
}

/** 实例标识颜色:自动为多实例分配不同颜色,用户可随时改成任意颜色。 */
function ColorSection({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (agent.id === "demo") return null;

  const update = async (color: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await setAgentColor(agent.id, color);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsRow
      title={t("agents.color.title")}
      description={t("agents.color.hint")}
      control={
        <InstanceColorPicker
          value={agent.color ?? null}
          disabled={busy}
          onChange={(color) => void update(color)}
          onClear={() => void update(null)}
        />
      }
    >
      {error !== null && <div className="form-error">{error}</div>}
    </SettingsRow>
  );
}

const DEFAULT_EFFORT_SELECT_VALUE = "__default__";

/** 思考强度控件样式:每个供应商可独立选择模型选择器中使用的 11 种滑块之一,默认垂直推子。 */
function EffortStyleSection({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const storedVariant = useStoredAgentEffortVariant(agent.id);
  const effectiveVariant = storedVariant ?? DEFAULT_EFFORT_VARIANT;
  const accentInfo = resolveEffortAccentInfo(agent);
  const [previewLevel, setPreviewLevel] = useState("medium");

  const defaultVariantName = t(`effortLab.variants.${DEFAULT_EFFORT_VARIANT}.name`);
  const options = [
    {
      value: DEFAULT_EFFORT_SELECT_VALUE,
      label: t("agents.effortStyle.defaultOption", { name: defaultVariantName }),
    },
    ...EFFORT_VARIANTS.map((meta, index) => ({
      value: meta.id,
      label: `${String(index + 1).padStart(2, "0")} · ${t(`effortLab.variants.${meta.id}.name`)}`,
    })),
  ];

  const previewOptions = [
    { id: "low", label: t("thinking.level.low") },
    { id: "medium", label: t("thinking.level.medium") },
    { id: "high", label: t("thinking.level.high") },
    { id: "max", label: t("thinking.level.max") },
  ];

  const meta = EFFORT_VARIANTS.find((item) => item.id === effectiveVariant);

  return (
    <SettingsRow
      title={t("agents.effortStyle.title")}
      description={t("agents.effortStyle.hint")}
      control={
        <Select
          value={storedVariant ?? DEFAULT_EFFORT_SELECT_VALUE}
          options={options}
          label={t("agents.effortStyle.selectLabel")}
          onChange={(next) => {
            if (next === DEFAULT_EFFORT_SELECT_VALUE) {
              setAgentEffortVariant(agent.id, null);
            } else if (isEffortSliderVariant(next)) {
              setAgentEffortVariant(agent.id, next);
            }
          }}
        />
      }
    >
      <div className={styles.effortCard} data-effort-setting={agent.id}>
        <div className={styles.effortPreview} data-orientation={meta?.orientation}>
          <EffortSlider
            variant={effectiveVariant}
            options={previewOptions}
            value={previewLevel}
            onChange={setPreviewLevel}
            accentColor={accentInfo.color}
            compact
            ariaLabel={t("agents.effortStyle.selectLabel")}
          />
        </div>
        <div className={styles.effortMeta}>
          <span className={styles.effortColorSource} data-accent-source={accentInfo.source}>
            <span
              className={styles.effortSwatch}
              style={accentInfo.color === undefined ? undefined : { background: accentInfo.color }}
              aria-hidden
            />
            {t(`agents.effortStyle.colorSource.${accentInfo.source}`)}
          </span>
          <Button variant="ghost" size="xs" onClick={() => openSettings("effortLab")}>
            {t("agents.effortStyle.openLab")}
          </Button>
        </div>
      </div>
    </SettingsRow>
  );
}

/** 环境变量:启动这个 Provider 时追加的变量(例如第二个账号的配置目录)。值只有 admin 读得到。 */
function EnvSection({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<ReadonlyArray<EnvRow> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let current = true;
    setRows(null);
    getAgentEnv(agent.id).then(
      (env) => current && setRows(envRows(env)),
      (reason: unknown) => current && setError(errorText(reason)),
    );
    return () => {
      current = false;
    };
  }, [agent.id]);

  const save = async () => {
    if (rows === null) return;
    const parsed = envFromRows(rows);
    if (parsed.problem !== null) {
      setError(t(parsed.problem === "name" ? "agents.env.invalidName" : "agents.env.duplicate"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setAgentEnv(agent.id, parsed.env);
      setSaved(true);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsRow title={t("agents.env.title")} description={t("agents.env.hint")}>
      {rows === null ? (
        <span className={styles.modelsEmpty}>{t("common.loading")}</span>
      ) : (
        <div className={styles.envBody}>
          <EnvEditor
            rows={rows}
            disabled={busy}
            onChange={(next) => {
              setRows(next);
              setSaved(false);
            }}
          />
          <div className={styles.actions}>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void save()}>
              {t("agents.save")}
            </Button>
            {saved && <span className={styles.modelsStatus}>{t("agents.env.saved")}</span>}
          </div>
        </div>
      )}
      {error !== null && <div className="form-error">{error}</div>}
    </SettingsRow>
  );
}

interface DetailProps {
  readonly agent: AgentInfo;
  readonly isDefault: boolean;
  readonly onRemoved: () => void;
  readonly onAddAccount?: () => void;
  /** 刚通过向导添加的 Provider:模型清单自动读一次。 */
  readonly autoFetchModels: boolean;
  readonly onModelsAutoFetched: () => void;
}

/** 右侧详情:状态、启动命令、测试启动、编辑/删除(自定义的),以及模型。 */
function Detail({
  agent,
  isDefault,
  onRemoved,
  onAddAccount,
  autoFetchModels,
  onModelsAutoFetched,
}: DetailProps) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const status = useStatus(agent);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | "running" | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recheck = () => {
    setChecking(true);
    setError(null);
    checkAgents(agent.id)
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => setChecking(false));
  };

  const runProbe = () => {
    setProbe("running");
    probeAgent(agent.id).then(setProbe, (reason: unknown) =>
      setProbe({ ok: false, ms: 0, error: errorText(reason) }),
    );
  };
  const remove = async () => {
    setError(null);
    try {
      await removeAgent(agent.id);
      onRemoved();
    } catch (reason) {
      setError(errorText(reason));
      setConfirming(false);
    }
  };

  const command = agent.command.join(" ");
  const probeText =
    probe === null
      ? null
      : probe === "running"
        ? t("agents.testing")
        : probe.ok
          ? t("agents.testOk", { ms: probe.ms })
          : t("agents.testBad", { detail: probe.error ?? "" });

  return (
    <div className={styles.detail}>
      <div className={styles.detailHeader}>
        <div className={styles.detailHead}>
          <div className={styles.detailIdentity}>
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
            <div className={styles.detailTitle}>
              <span className={styles.detailName}>{agent.name}</span>
              <span className={styles.detailMeta}>
                {[
                  agent.kind === "pi" ? t("agents.kindPi") : t("agents.kindAcp"),
                  agent.source === "builtin"
                    ? agent.builtin
                      ? t("agents.builtin")
                      : t("agents.sourceBuiltinInstance")
                    : agent.source === "registry"
                      ? t("agents.sourceRegistry")
                      : t("agents.customAgent"),
                  ...(agent.builtin ? [] : [agent.id]),
                  ...(isDefault ? [t("agents.default")] : []),
                ].join(" · ")}
              </span>
            </div>
          </div>
          <div className={styles.detailActions}>
            <Button
              size="sm"
              onClick={recheck}
              disabled={checking || !agent.enabled || !agent.installed}
            >
              <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
              {checking ? t("agents.refreshing") : t("agents.refresh")}
            </Button>
            <Button size="sm" onClick={runProbe} disabled={probe === "running" || !agent.installed}>
              {t("agents.test")}
            </Button>
            {onAddAccount !== undefined && (
              <Button size="sm" variant="outline" data-add-account onClick={onAddAccount}>
                <Plus size={13} strokeWidth={1.75} aria-hidden />
                {agent.isolation?.supported === true
                  ? t("agents.addAccount")
                  : t("agents.addAnotherInstance")}
              </Button>
            )}
            {agent.id !== "demo" && (
              <Button
                size="sm"
                variant={confirming ? "danger" : "ghost"}
                icon={!confirming}
                aria-label={
                  agent.builtin
                    ? t("agents.resetNamed", { name: agent.name })
                    : t("agents.removeNamed", { name: agent.name })
                }
                title={
                  agent.builtin
                    ? t("agents.reset")
                    : agent.profile?.mode === "managed"
                      ? t("agents.removeManagedTitle")
                      : t("common.delete")
                }
                onClick={() => (confirming ? void remove() : setConfirming(true))}
                onBlur={() => setConfirming(false)}
              >
                {confirming ? (
                  agent.builtin ? (
                    t("agents.confirmReset")
                  ) : (
                    t("agents.confirmRemove")
                  )
                ) : agent.builtin ? (
                  <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
                ) : (
                  <Trash2 size={14} strokeWidth={1.75} aria-hidden />
                )}
              </Button>
            )}
          </div>
        </div>
        <span className={styles.detailStatus}>
          <StatusDot tone={status.tone} />
          {[
            status.tone === "ok" && formatAccount(agent) !== null
              ? formatAccount(agent)
              : status.text,
            probeText,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      {error !== null && <div className="form-error">{error}</div>}
      <div className={styles.rows}>
        <SettingsRow title={t("agents.status")} description={t("agents.statusHint")}>
          <div className={styles.statusDetail}>
            <span>
              {[
                agent.version === null ? null : t("agents.version", { version: agent.version }),
                agent.auth === "authenticated"
                  ? formatAccount(agent) === null
                    ? t("agents.authYes")
                    : `${t("agents.authYes")} (${formatAccount(agent)})`
                  : agent.auth === "unauthenticated"
                    ? t("agents.authNo")
                    : t("agents.authUnknown"),
                agent.checkedAt === null
                  ? t("agents.neverChecked")
                  : t("agents.checkedAt", { time: formatDateTime(agent.checkedAt) }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {agent.message !== undefined && agent.installed && agent.enabled && (
              <span className={styles.statusMessage}>{agent.message}</span>
            )}
            {agent.capabilities.approvals === false && (
              <span className={styles.statusMessage}>{t("agents.approvalsOff")}</span>
            )}
          </div>
        </SettingsRow>
        <InstallRow agent={agent} />
        <AgentAuthSection agent={agent} />
        <ProfileSection agent={agent} />
        <ColorSection agent={agent} />
        <EffortStyleSection agent={agent} />
        <SettingsRow
          title={t("agents.command")}
          description={
            agent.builtin && command === "" ? (
              t("agents.demoHint")
            ) : (
              <code className={styles.command}>{command}</code>
            )
          }
          control={
            agent.builtin ? undefined : (
              <Button size="sm" variant="ghost" onClick={() => setEditing((value) => !value)}>
                {t("agents.edit")}
              </Button>
            )
          }
        >
          {editing && <AgentForm initial={agent} onDone={() => setEditing(false)} />}
        </SettingsRow>
        <EnvSection agent={agent} />
      </div>
      <ModelsSection
        agent={agent}
        autoFetch={autoFetchModels}
        onAutoFetched={onModelsAutoFetched}
      />
    </div>
  );
}

/**
 * Provider(只有 admin 看得到):左边列出所有 Provider(开关启用/关闭),
 * 右边是选中那个的详情和模型;最下面可以添加自定义命令。
 */
export function AgentsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const list = useAgents();
  const [picked, setPicked] = useState<string | null>(null);
  /** 刚通过向导添加、还没自动读过模型的 Provider。 */
  const [fresh, setFresh] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [addTarget, setAddTarget] = useState<AddProviderTarget | "any" | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  if (info === null || !info.scopes.includes("admin")) return null;
  if (list === null) return <div className={styles.loading}>{t("common.loading")}</div>;

  const adding = addTarget !== null;
  const listed = list.agents.filter((agent) => agent.listed);
  const selected = listed.find((agent) => agent.id === picked) ?? listed[0];
  const listedIds = listed.map((agent) => agent.id);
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
        <div className={styles.list}>
          <div className={styles.listHead}>
            <span>{t("agents.providers")}</span>
            <span className={styles.listHeadActions}>
              <Button
                size="xs"
                variant="ghost"
                icon
                aria-label={t("agents.addSection")}
                title={t("agents.addSection")}
                data-add-provider
                onClick={() => setAddTarget("any")}
              >
                <Plus size={13} strokeWidth={1.75} aria-hidden />
              </Button>
              <Button
                size="xs"
                variant="ghost"
                icon
                aria-label={t("agents.refreshAll")}
                title={t("agents.refreshAll")}
                disabled={checkingAll}
                onClick={() => {
                  setCheckingAll(true);
                  checkAgents()
                    .catch(() => {})
                    .finally(() => setCheckingAll(false));
                }}
              >
                <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
              </Button>
            </span>
          </div>
          <SortableList ids={listedIds} onReorder={onReorder}>
            {listed.map((agent) => (
              <SortableItem key={agent.id} id={agent.id}>
                <ListRow
                  agent={agent}
                  isDefault={agent.id === list.defaultAgentId}
                  selected={agent.id === selected?.id}
                  onSelect={() => setPicked(agent.id)}
                />
              </SortableItem>
            ))}
          </SortableList>
          {orderError !== null && <div className={styles.orderError}>{orderError}</div>}
          <button type="button" className={styles.addRow} onClick={() => setAddTarget("any")}>
            <Plus size={16} strokeWidth={1.75} aria-hidden />
            {t("agents.addSection")}
          </button>
        </div>
        <div className={styles.detailPane}>
          {selected !== undefined && (
            <Detail
              key={selected.id}
              agent={selected}
              isDefault={selected.id === list.defaultAgentId}
              onRemoved={() => setPicked(null)}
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
          }}
        />
      )}
    </div>
  );
}
