import type { AgentInfo, AgentModel, AgentModelState } from "@zulv/contracts";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from "lucide-react";
import { useState } from "react";
import { setModelFavorite, updateAgentModels } from "../../agents/agents.ts";
import { FUSION_LABEL, isFusionModel } from "../../agents/fusion.ts";
import { ModelBadges, describePricing, modelTranslate } from "../../agents/ModelBadges.tsx";
import { clusterByGroup, modelHeadings, sameModelGroup } from "../../agents/modelGroups.ts";
import { modelGroupLabel, pricingRowTag } from "../../agents/modelInfo.ts";
import { useDateTimeFormat } from "../../i18n/format.ts";
import { useTranslation } from "../../i18n/index.ts";
import { errorText } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { ownModel } from "../customModel.ts";
import { CustomModelForm } from "../CustomModelForm.tsx";
import { SettingsRow } from "../primitives.tsx";
import { matchesModelFilter, type ModelFilterMode } from "./agentFilters.ts";
import styles from "./AgentModelsTab.module.css";

const NO_PLAN = "none";
const SEARCH_THRESHOLD = 4;

type ModelGroup = "favorite" | "visible" | "hidden";

interface ModelRowProps {
  readonly model: AgentModel;
  readonly custom: boolean;
  readonly hidden: boolean;
  readonly favorite: boolean;
  readonly move: { readonly up: boolean; readonly down: boolean } | null;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onToggleFavorite: () => void;
  readonly onSetHidden: (hidden: boolean) => void;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}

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
  const priceTag = pricingRowTag(model);
  const hasHoverActions = move !== null || custom;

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
        {model.extraCost === true && (
          <span
            className={styles.modelTag}
            data-cost-tier="extra"
            title={describePricing(model, modelTranslate(t)).join("\n") || undefined}
          >
            {t("model.extraCost")}
          </span>
        )}
        {priceTag !== null && (
          <span
            className={styles.modelTag}
            data-cost-tier={priceTag.tier}
            title={describePricing(model, modelTranslate(t)).join("\n") || undefined}
          >
            {priceTag.label}
          </span>
        )}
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

      {hasHoverActions && (
        <span className={styles.hoverActions}>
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
        </span>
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

interface AgentModelsTabProps {
  readonly agent: AgentInfo;
  readonly state: AgentModelState | null;
  readonly fetching: boolean;
  readonly error: string | null;
  readonly onStateChange: (next: AgentModelState) => void;
  readonly onError: (message: string | null) => void;
  readonly onFetch: () => void;
}

/** 模型管理 Tab：工具栏 + 快捷筛选胶囊 + 顶部展开的自定义模型表单 + 降噪舒展列表。 */
export function AgentModelsTab({
  agent,
  state,
  fetching,
  error,
  onStateChange,
  onError,
  onFetch,
}: AgentModelsTabProps) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const [filter, setFilter] = useState("");
  const [filterMode, setFilterMode] = useState<ModelFilterMode>("all");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [fusionOpen, setFusionOpen] = useState(false);

  const run = (task: Promise<AgentModelState>) => {
    onError(null);
    task.then(onStateChange, (reason: unknown) => onError(errorText(reason)));
  };

  const fetched = state?.fetched ?? null;
  const reported = fetched?.models ?? [];
  const reportedIds = new Set(reported.map((model) => model.id));
  const customModels = (state?.custom ?? []).filter((model) => !reportedIds.has(model.id));
  const customIds = new Set(customModels.map((model) => model.id));
  const hidden = new Set(state?.hidden ?? []);
  const favorites = new Set(state?.favorites ?? []);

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
  const matchesAll = (model: AgentModel) => {
    const flags = {
      favorite: favorites.has(model.id),
      hidden: !customIds.has(model.id) && hidden.has(model.id),
      custom: customIds.has(model.id),
    };
    if (!matchesModelFilter(filterMode, flags)) return false;
    return (
      needle === "" ||
      model.name.toLowerCase().includes(needle) ||
      model.id.toLowerCase().includes(needle)
    );
  };

  const fusionModels = all.filter((model) => isFusionModel(model));
  const listed = all.filter((model) => !isFusionModel(model));
  const display = listed
    .filter(matchesAll)
    .map((model) => ({ model, group: groupOf(model) }))
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));

  const favoriteCount = all.filter((model) => favorites.has(model.id)).length;
  const hiddenCount = reported.filter((model) => hidden.has(model.id)).length;
  const visibleCount = all.length - hiddenCount;
  const allHidden = reported.length > 0 && hiddenCount === reported.length;
  const groupsShown = new Set(display.map((entry) => entry.group)).size;
  const providerHeadings = modelHeadings(
    display.filter((entry) => entry.group === "visible").map((entry) => entry.model),
    t("model.groupOther"),
  );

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

  const saveCustom = (next: ReadonlyArray<AgentModel>) =>
    run(updateAgentModels(agent.id, { custom: next.map(ownModel) }));

  const addCustom = (model: AgentModel) => {
    if (reportedIds.has(model.id) || customIds.has(model.id)) {
      onError(t("agents.models.duplicate"));
      return;
    }
    setAdding(false);
    saveCustom([...customModels, model]);
  };

  const editCustom = (model: AgentModel) => {
    setEditing(null);
    saveCustom(customModels.map((entry) => (entry.id === model.id ? model : entry)));
  };

  const groupLabel: Record<ModelGroup, string> = {
    favorite: t("agents.models.groupFavorites"),
    visible: t("agents.models.groupAll"),
    hidden: t("agents.models.groupHidden"),
  };

  const fusionList = fusionModels.filter(matchesAll);
  const fusionExpanded = fusionOpen || needle !== "" || filterMode !== "all";
  const fusionHeadings = modelHeadings(
    fusionList.map((model) => ({ id: model.id, group: model.fusion?.main })),
    t("model.groupOther"),
  );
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
            disabled={needle !== "" || filterMode !== "all"}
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
  const canReorder = needle === "" && filterMode === "all";

  const filterPills: ReadonlyArray<{
    readonly id: ModelFilterMode;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "all", label: t("agents.models.filterAll"), count: all.length },
    ...(favoriteCount > 0
      ? [
          {
            id: "favorite" as const,
            label: t("agents.models.groupFavorites"),
            count: favoriteCount,
          },
        ]
      : []),
    { id: "visible", label: t("agents.models.filterVisible"), count: visibleCount },
    ...(hiddenCount > 0
      ? [{ id: "hidden" as const, label: t("agents.models.groupHidden"), count: hiddenCount }]
      : []),
    ...(customModels.length > 0
      ? [{ id: "custom" as const, label: t("agents.models.custom"), count: customModels.length }]
      : []),
  ];

  return (
    <div className={styles.root} data-agent-tab-panel="models">
      <div className={styles.toolbarCard}>
        <div className={styles.toolbarTop}>
          <div className={styles.fetchGroup}>
            <Button size="sm" onClick={onFetch} disabled={fetching || !agent.installed}>
              <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
              {fetching
                ? t("agents.models.fetching")
                : fetched === null
                  ? t("agents.models.fetch")
                  : t("agents.models.refetch")}
            </Button>
            <span className={styles.statusText}>
              {fetched === null
                ? t("agents.models.neverFetched")
                : t("agents.models.fetchedAt", { time: formatDateTime(fetched.fetchedAt) })}
            </span>
          </div>

          <div className={styles.toolbarActions}>
            {!adding && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditing(null);
                  setAdding(true);
                }}
              >
                <Plus size={13} strokeWidth={1.75} aria-hidden />
                {t("agents.models.addCustom")}
              </Button>
            )}
          </div>
        </div>

        <span className={styles.hint}>{t("agents.models.hint")}</span>

        {state?.plans !== undefined && (
          <div className={styles.planRow}>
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
          </div>
        )}

        {all.length > 0 && (
          <div className={styles.filterBar}>
            {(all.length >= SEARCH_THRESHOLD || filter !== "") && (
              <div className={styles.searchWrap}>
                <Search size={12} strokeWidth={1.8} aria-hidden />
                <input
                  className={styles.searchInput}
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
              </div>
            )}

            <div
              className={styles.pills}
              role="group"
              aria-label={t("agents.models.filterModeLabel")}
            >
              {filterPills.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.pill}
                  aria-pressed={filterMode === item.id}
                  data-model-filter={item.id}
                  onClick={() => setFilterMode(item.id)}
                >
                  <span>{item.label}</span>
                  <span className={styles.pillCount}>{item.count}</span>
                </button>
              ))}
            </div>

            {reported.length > 0 && (
              <Button size="xs" variant="ghost" className={styles.bulkToggle} onClick={toggleAll}>
                {allHidden ? t("agents.models.showAll") : t("agents.models.hideAll")}
              </Button>
            )}
          </div>
        )}
      </div>

      {adding && (
        <div className={styles.addFormWrap} data-add-model-form="">
          <CustomModelForm onSubmit={addCustom} onCancel={() => setAdding(false)} />
        </div>
      )}

      {error !== null && <div className="form-error">{error}</div>}

      <div className={styles.listCard}>
        {state === null ? (
          <div className={styles.empty}>{t("common.loading")}</div>
        ) : display.length === 0 && fusionBlock === null ? (
          <div className={styles.empty}>
            {needle !== "" || filterMode !== "all"
              ? t("agents.models.noMatch")
              : t("agents.models.empty")}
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
                      {modelGroupLabel(providerHeading, t)}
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
                        !canReorder || group === "hidden"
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
                        onError(null);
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
    </div>
  );
}
