import type {
  AgentInfo,
  AgentKind,
  AgentModel,
  AgentModelState,
  ProbeResult,
} from "@zulv/contracts";
import { ArrowDown, ArrowUp, Plus, RefreshCw, RotateCcw, Star, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  cancelAgentInstall,
  checkAgents,
  fetchAgentModels,
  getAgentModels,
  getAgentEnv,
  installAgent,
  probeAgent,
  removeAgent,
  removeAgentInstall,
  saveAgent,
  setAgentEnabled,
  setAgentEnv,
  setModelFavorite,
  updateAgentModels,
  useAgents,
} from "../agents.ts";
import { agentProblem } from "../agentChoice.ts";
import { useServerInfo } from "../hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { formatDateTime } from "../i18n/format.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./AgentsPage.module.css";
import { AddProviderDialog } from "./AddProviderDialog.tsx";
import { envFromRows, envRows, type EnvRow } from "./addProvider.ts";
import { EnvEditor } from "./EnvEditor.tsx";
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
  readonly onRemove: () => void;
}

/** 一个模型:星标收藏、名字和 id、手动添加的可删除,开关决定它出不出现在选择器里(照 Dispatch)。 */
function ModelRow({
  model,
  custom,
  hidden,
  favorite,
  move,
  onMove,
  onToggleFavorite,
  onSetHidden,
  onRemove,
}: ModelRowProps) {
  const { t } = useTranslation();
  return (
    <div className={styles.modelRow} data-hidden={hidden || undefined} data-model-id={model.id}>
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
      </span>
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
 * 一个 Provider 的模型(照 Dispatch):读到的模型默认就出现在对话的选择器里,开关可以隐藏;
 * 清单里没有的可以手动添加(总是显示);星标收藏的排在前面。清单只在点"读取模型"时才向 Provider 要。
 */
function ModelsSection({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const [state, setState] = useState<AgentModelState | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [custom, setCustom] = useState("");

  useEffect(() => {
    let current = true;
    setState(null);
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
  // 手动排过的在前,没排过的跟在后面,保持清单里的先后
  const rank = new Map((state?.order ?? []).map((id, index) => [id, index]));
  const all = [...reported, ...customModels]
    .map((model, index) => ({ model, index }))
    .sort(
      (a, b) =>
        (rank.get(a.model.id) ?? Infinity) - (rank.get(b.model.id) ?? Infinity) ||
        a.index - b.index,
    )
    .map(({ model }) => model);
  const groupOf = (model: AgentModel): ModelGroup =>
    favorites.has(model.id)
      ? "favorite"
      : !customIds.has(model.id) && hidden.has(model.id)
        ? "hidden"
        : "visible";
  const order: ReadonlyArray<ModelGroup> = ["favorite", "visible", "hidden"];
  const needle = filter.trim().toLowerCase();
  const display = all
    .filter(
      (model) =>
        needle === "" ||
        model.name.toLowerCase().includes(needle) ||
        model.id.toLowerCase().includes(needle),
    )
    .map((model) => ({ model, group: groupOf(model) }))
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const favoriteCount = all.filter((model) => favorites.has(model.id)).length;
  const hiddenCount = reported.filter((model) => hidden.has(model.id)).length;
  const allHidden = reported.length > 0 && hiddenCount === reported.length;
  // 显示出来的有几个组;不止一个时才需要分组标签
  const groupsShown = new Set(display.map((entry) => entry.group)).size;

  // 只在同一组里挪(收藏 / 全部);和相邻的一项互换位置,写成完整的顺序
  const move = (modelId: string, direction: -1 | 1) => {
    const group = groupOf(all.find((model) => model.id === modelId)!);
    const peers = all.filter((model) => groupOf(model) === group);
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
  const toggleAll = () =>
    run(
      updateAgentModels(agent.id, {
        hidden: allHidden
          ? [...hidden].filter((id) => !reportedIds.has(id))
          : [...new Set([...hidden, ...reported.map((model) => model.id)])],
      }),
    );
  const addCustom = () => {
    const id = custom.trim();
    if (id === "") return;
    if (reportedIds.has(id) || customIds.has(id)) {
      setError(t("agents.models.duplicate"));
      return;
    }
    setCustom("");
    setAdding(false);
    run(updateAgentModels(agent.id, { custom: [...customModels, { id, name: id }] }));
  };
  const fetchModels = () => {
    setFetching(true);
    setError(null);
    fetchAgentModels(agent.id)
      .then(setState, (reason: unknown) => setError(errorText(reason)))
      .finally(() => setFetching(false));
  };

  const groupLabel: Record<ModelGroup, string> = {
    favorite: t("agents.models.groupFavorites"),
    visible: t("agents.models.groupAll"),
    hidden: t("agents.models.groupHidden"),
  };

  return (
    <section className={styles.detailSection}>
      <h4 className={styles.detailSectionTitle}>{t("agents.models.title")}</h4>
      <div className={styles.models}>
        <div className={styles.modelsHint}>{t("agents.models.hint")}</div>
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
            <Button size="xs" variant="ghost" onClick={() => setAdding(true)}>
              <Plus size={12} strokeWidth={1.75} aria-hidden />
              {t("agents.models.addCustom")}
            </Button>
          )}
        </div>
        <div className={styles.modelList}>
          {state === null ? (
            <div className={styles.modelsEmpty}>{t("common.loading")}</div>
          ) : display.length === 0 ? (
            <div className={styles.modelsEmpty}>
              {needle !== "" ? t("agents.models.noMatch") : t("agents.models.empty")}
            </div>
          ) : (
            display.map(({ model, group }, index) => {
              const peers = display.filter((entry) => entry.group === group);
              const at = peers.findIndex((entry) => entry.model.id === model.id);
              return (
                <div key={model.id}>
                  {(index === 0 || display[index - 1]!.group !== group) && groupsShown > 1 && (
                    <div className={styles.groupLabel}>{groupLabel[group]}</div>
                  )}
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
                    onRemove={() =>
                      run(
                        updateAgentModels(agent.id, {
                          custom: customModels.filter((entry) => entry.id !== model.id),
                        }),
                      )
                    }
                  />
                </div>
              );
            })
          )}
        </div>
        {adding && (
          <form
            className={styles.modelCustom}
            onSubmit={(event) => {
              event.preventDefault();
              addCustom();
            }}
          >
            <input
              autoFocus
              aria-label={t("agents.models.customLabel")}
              placeholder={t("agents.models.customPlaceholder")}
              value={custom}
              onChange={(event) => {
                setCustom(event.target.value);
                setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setAdding(false);
                  setCustom("");
                }
              }}
            />
            <Button type="submit" size="sm" disabled={custom.trim() === ""}>
              {t("agents.models.customAdd")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setAdding(false);
                setCustom("");
              }}
            >
              {t("common.cancel")}
            </Button>
          </form>
        )}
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

/**
 * 安装(照 Dispatch):没装且 zulv 能装就给"安装"按钮(服务端装到 zulv 自己的目录,不装到全局);
 * 装不了或只能自己装就给命令和文档;装过的给"移除"。用户自己装在 PATH 里的什么也不显示。
 */
function InstallRow({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const setup = agent.setup;
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (setup === undefined) return null;

  const installing = pending || setup.installing;
  const run = (action: () => Promise<void>) => {
    setError(null);
    setPending(true);
    action()
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => {
        setPending(false);
        setConfirming(false);
      });
  };
  const failure = error ?? setup.installError ?? null;
  const pkg = `${setup.package ?? ""}@${setup.version ?? ""}`;

  if (installing)
    return (
      <SettingsRow
        title={t("agents.install.title")}
        description={t("agents.install.installing", { pkg })}
        control={
          <Button size="sm" variant="ghost" onClick={() => void cancelAgentInstall(agent.id)}>
            {t("common.cancel")}
          </Button>
        }
      />
    );

  if (!agent.installed) {
    const manual = setup.installCommand !== undefined || setup.documentationUrl !== undefined;
    return (
      <SettingsRow
        title={t("agents.install.title")}
        description={
          setup.installable
            ? setup.canInstall
              ? t(
                  agent.source === "registry"
                    ? "agents.install.managedHintRegistry"
                    : "agents.install.managedHint",
                  { pkg },
                )
              : t("agents.install.blocked", { reason: setup.installBlocked ?? "" })
            : t("agents.install.manualHint")
        }
        control={
          setup.installable ? (
            <Button
              size="sm"
              variant="primary"
              disabled={!setup.canInstall}
              onClick={() => run(() => installAgent(agent.id))}
            >
              {t("agents.install.button")}
            </Button>
          ) : undefined
        }
      >
        {(failure !== null || manual) && (
          <div className={styles.installBody}>
            {failure !== null && (
              <div className="form-error">{t("agents.install.failed", { detail: failure })}</div>
            )}
            {setup.installCommand !== undefined && (
              <div className={styles.installCommand}>
                <code className={styles.command}>{setup.installCommand}</code>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void navigator.clipboard?.writeText(setup.installCommand ?? "")}
                >
                  {t("agents.install.copy")}
                </Button>
              </div>
            )}
            {setup.documentationUrl !== undefined && (
              <a
                className={styles.link}
                href={setup.documentationUrl}
                target="_blank"
                rel="noreferrer"
              >
                {t("agents.install.docs")}
              </a>
            )}
          </div>
        )}
      </SettingsRow>
    );
  }

  if (!setup.managed) return null;
  return (
    <SettingsRow
      title={t("agents.install.title")}
      description={t("agents.install.managed", { pkg })}
      control={
        <Button
          size="sm"
          variant={confirming ? "danger" : "ghost"}
          onBlur={() => setConfirming(false)}
          onClick={() =>
            confirming ? run(() => removeAgentInstall(agent.id)) : setConfirming(true)
          }
        >
          {confirming ? t("agents.confirmRemove") : t("agents.install.remove")}
        </Button>
      }
    >
      {failure !== null && <div className="form-error">{failure}</div>}
    </SettingsRow>
  );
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

/** 左侧列表的一行:点击看详情,右边的开关启用/关闭(照 Dispatch)。 */
function ListRow({ agent, isDefault, selected, onSelect }: ListRowProps) {
  const { t } = useTranslation();
  const status = useStatus(agent);
  const [error, setError] = useState<string | null>(null);
  return (
    <div
      className={styles.listRow}
      data-selected={selected || undefined}
      data-off={!agent.enabled || undefined}
      data-agent-row={agent.id}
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
          {agent.name}
          {isDefault && <span className={styles.badge}>{t("agents.default")}</span>}
        </span>
        <span className={styles.listStatus} title={error ?? status.text}>
          <StatusDot tone={status.tone} />
          {error ?? status.text}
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
}

/** 右侧详情:状态、启动命令、测试启动、编辑/删除(自定义的),以及模型。 */
function Detail({ agent, isDefault, onRemoved }: DetailProps) {
  const { t } = useTranslation();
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
      <div className={styles.detailHead}>
        <ProviderIcon agent={agent} size="lg" />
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
          <span className={styles.statusLine}>
            <StatusDot tone={status.tone} />
            {[status.text, probeText].filter(Boolean).join(" · ")}
          </span>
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
              title={agent.builtin ? t("agents.reset") : t("common.delete")}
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
      {error !== null && <div className="form-error">{error}</div>}
      <div className={styles.rows}>
        <SettingsRow title={t("agents.status")} description={t("agents.statusHint")}>
          <div className={styles.statusDetail}>
            <span>
              {[
                agent.version === null ? null : t("agents.version", { version: agent.version }),
                agent.auth === "authenticated"
                  ? t("agents.authYes")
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
          </div>
        </SettingsRow>
        <InstallRow agent={agent} />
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
      <ModelsSection agent={agent} />
    </div>
  );
}

/**
 * Provider(只有 admin 看得到),照 Dispatch 的布局:左边列出所有 Provider(开关启用/关闭),
 * 右边是选中那个的详情和模型;最下面可以添加自定义命令。
 */
export function AgentsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const list = useAgents();
  const [picked, setPicked] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [adding, setAdding] = useState(false);
  if (info === null || !info.scopes.includes("admin")) return null;
  if (list === null) return <div className={styles.loading}>{t("common.loading")}</div>;

  const listed = list.agents.filter((agent) => agent.listed);
  const selected = listed.find((agent) => agent.id === picked) ?? listed[0];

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
                onClick={() => setAdding(true)}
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
          {listed.map((agent) => (
            <ListRow
              key={agent.id}
              agent={agent}
              isDefault={agent.id === list.defaultAgentId}
              selected={agent.id === selected?.id}
              onSelect={() => setPicked(agent.id)}
            />
          ))}
          <button type="button" className={styles.addRow} onClick={() => setAdding(true)}>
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
            />
          )}
        </div>
      </div>
      {adding && (
        <AddProviderDialog open onOpenChange={setAdding} list={list} onCreated={setPicked} />
      )}
    </div>
  );
}
