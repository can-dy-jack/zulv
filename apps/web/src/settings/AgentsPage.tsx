import type {
  AgentInfo,
  AgentKind,
  AgentModel,
  AgentModelState,
  ProbeResult,
} from "@zulv/contracts";
import { useEffect, useState } from "react";
import {
  fetchAgentModels,
  getAgentModels,
  probeAgent,
  removeAgent,
  saveAgent,
  setAgentModels,
  useAgents,
} from "../agents.ts";
import { useServerInfo } from "../hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { formatDateTime } from "../i18n/format.ts";
import { errorText } from "../i18n/messages.ts";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import styles from "./AgentsPage.module.css";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

interface AgentFormProps {
  readonly initial?: AgentInfo;
  readonly onDone: () => void;
}

/** 新建或修改自定义 agent:名字、协议(新建时才能选)、启动命令。 */
function AgentForm({ initial, onDone }: AgentFormProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState<AgentKind>(initial?.kind ?? "acp");
  const [command, setCommand] = useState(initial?.command.join(" ") ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      await saveAgent({
        ...(initial === undefined ? {} : { agentId: initial.id }),
        name,
        kind,
        command,
      });
      if (initial === undefined) {
        setName("");
        setCommand("");
      }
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
      {initial === undefined && (
        <SegmentedControl
          label={t("agents.kind")}
          value={kind}
          options={[
            { value: "acp", label: t("agents.kindAcp") },
            { value: "pi", label: t("agents.kindPi") },
          ]}
          onChange={setKind}
        />
      )}
      <input
        aria-label={t("agents.command")}
        placeholder={t(kind === "pi" ? "agents.commandPlaceholderPi" : "agents.commandPlaceholder")}
        value={command}
        onChange={(event) => setCommand(event.target.value)}
      />
      <div className={styles.actions}>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={busy || name.trim() === "" || command.trim() === ""}
        >
          {initial === undefined ? t("agents.add") : t("agents.save")}
        </Button>
        {initial !== undefined && (
          <Button size="sm" variant="ghost" onClick={onDone}>
            {t("common.cancel")}
          </Button>
        )}
      </div>
      {error !== null && <div className="form-error">{error}</div>}
    </form>
  );
}

const FILTER_THRESHOLD = 8;

/**
 * 一个 provider 的模型:手动点"读取"问 provider 要完整清单,勾出要在对话里用的那一部分(存在服务端),
 * 对话里的选择只显示勾了的,不会再去问 provider。清单里没有的模型可以手填 id。
 */
function ModelsPanel({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const [state, setState] = useState<AgentModelState | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [custom, setCustom] = useState("");

  useEffect(() => {
    let current = true;
    getAgentModels(agent.id).then(
      (next) => current && setState(next),
      (reason: unknown) => current && setError(errorText(reason)),
    );
    return () => {
      current = false;
    };
  }, [agent.id]);

  const selected = state?.selected ?? [];
  const selectedIds = new Set(selected.map((model) => model.id));
  const fetched = state?.fetched ?? null;
  const reported = fetched?.models ?? [];
  const reportedIds = new Set(reported.map((model) => model.id));
  // 手填的,或者 provider 后来不再报告的
  const extra = selected.filter((model) => !reportedIds.has(model.id));
  const needle = filter.trim().toLowerCase();
  const visible =
    needle === ""
      ? reported
      : reported.filter(
          (model) =>
            model.name.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle),
        );

  const apply = (next: ReadonlyArray<AgentModel>) => {
    setError(null);
    setAgentModels(agent.id, next).then(setState, (reason: unknown) => setError(errorText(reason)));
  };
  const toggle = (model: AgentModel) =>
    apply(
      selectedIds.has(model.id)
        ? selected.filter((entry) => entry.id !== model.id)
        : [...selected, model],
    );
  const allVisibleSelected = visible.length > 0 && visible.every((m) => selectedIds.has(m.id));
  const toggleVisible = () => {
    const visibleIds = new Set(visible.map((model) => model.id));
    apply(
      allVisibleSelected
        ? selected.filter((model) => !visibleIds.has(model.id))
        : [...selected, ...visible.filter((model) => !selectedIds.has(model.id))],
    );
  };
  const addCustom = () => {
    const id = custom.trim();
    if (id === "") return;
    setCustom("");
    if (!selectedIds.has(id)) apply([...selected, { id, name: id }]);
  };
  const fetchModels = () => {
    setFetching(true);
    setError(null);
    fetchAgentModels(agent.id)
      .then(setState, (reason: unknown) => setError(errorText(reason)))
      .finally(() => setFetching(false));
  };

  const row = (model: AgentModel, removable: boolean) => (
    <label key={model.id} className={styles.modelRow}>
      <input type="checkbox" checked={selectedIds.has(model.id)} onChange={() => toggle(model)} />
      <span className={styles.modelName}>{model.name}</span>
      <span className={styles.modelId}>
        {model.description ?? (model.name === model.id ? "" : model.id)}
      </span>
      {removable && <span className={styles.modelTag}>{t("agents.models.manual")}</span>}
    </label>
  );

  return (
    <div className={styles.models}>
      <div className={styles.modelsHead}>
        <Button size="sm" onClick={fetchModels} disabled={fetching || !agent.available}>
          {fetching
            ? t("agents.models.fetching")
            : fetched === null
              ? t("agents.models.fetch")
              : t("agents.models.refetch")}
        </Button>
        <span className={styles.modelsStatus}>
          {fetched === null
            ? t("agents.models.neverFetched")
            : t("agents.models.fetchedInfo", {
                count: reported.length,
                time: formatDateTime(fetched.fetchedAt),
              })}
          {" · "}
          {t("agents.models.selectedCount", { count: selected.length })}
        </span>
      </div>
      <div className={styles.modelsHint}>{t("agents.models.hint")}</div>
      {reported.length > FILTER_THRESHOLD && (
        <div className={styles.modelsTools}>
          <input
            aria-label={t("agents.models.filter")}
            placeholder={t("agents.models.filter")}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <Button size="sm" variant="ghost" onClick={toggleVisible} disabled={visible.length === 0}>
            {allVisibleSelected
              ? t("agents.models.clearVisible")
              : t("agents.models.selectVisible")}
          </Button>
        </div>
      )}
      {(reported.length > 0 || extra.length > 0) && (
        <div className={styles.modelList}>
          {extra.map((model) => row(model, true))}
          {visible.map((model) => row(model, false))}
          {visible.length === 0 && reported.length > 0 && (
            <div className={styles.modelsHint}>{t("agents.models.noMatch")}</div>
          )}
        </div>
      )}
      <form
        className={styles.modelCustom}
        onSubmit={(event) => {
          event.preventDefault();
          addCustom();
        }}
      >
        <input
          aria-label={t("agents.models.customLabel")}
          placeholder={t("agents.models.customPlaceholder")}
          value={custom}
          onChange={(event) => setCustom(event.target.value)}
        />
        <Button type="submit" size="sm" disabled={custom.trim() === ""}>
          {t("agents.models.customAdd")}
        </Button>
      </form>
      {error !== null && <div className="form-error">{error}</div>}
    </div>
  );
}

function AgentRow({
  agent,
  isDefault,
}: {
  readonly agent: AgentInfo;
  readonly isDefault: boolean;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [showModels, setShowModels] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | "running" | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    } catch (reason) {
      setError(errorText(reason));
      setConfirming(false);
    }
  };

  const command = agent.command.join(" ");
  const status = !agent.available
    ? t("agents.notFound", { command: agent.command[0] ?? "" })
    : probe === "running"
      ? t("agents.testing")
      : probe === null
        ? t("agents.available")
        : probe.ok
          ? t("agents.testOk", { ms: probe.ms })
          : t("agents.testBad", { detail: probe.error ?? "" });
  const description = [agent.builtin && command === "" ? t("agents.demoHint") : command, status]
    .filter((part) => part !== "")
    .join(" · ");

  return (
    <SettingsRow
      title={`${agent.name}${isDefault ? ` · ${t("agents.default")}` : ""}`}
      description={description}
      control={
        <div className={styles.controls}>
          <Button size="sm" onClick={runProbe} disabled={probe === "running"}>
            {t("agents.test")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setShowModels((value) => !value)}>
            {t("agents.models.button", { count: agent.models.length })}
          </Button>
          {!agent.builtin && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setEditing((value) => !value)}>
                {t("agents.edit")}
              </Button>
              <Button
                size="sm"
                variant={confirming ? "primary" : "ghost"}
                onClick={() => (confirming ? void remove() : setConfirming(true))}
              >
                {confirming ? t("agents.confirmRemove") : t("common.delete")}
              </Button>
            </>
          )}
        </div>
      }
    >
      {showModels && <ModelsPanel agent={agent} />}
      {editing && <AgentForm initial={agent} onDone={() => setEditing(false)} />}
      {error !== null && <div className="form-error">{error}</div>}
    </SettingsRow>
  );
}

/** Agent(只有 admin 看得到):内置预设加自定义命令;新线程在输入框里选其中一个。 */
export function AgentsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const list = useAgents();
  if (info === null || !info.scopes.includes("admin")) return null;

  return (
    <>
      <SettingsSection title={t("agents.list")}>
        {list === null ? (
          <SettingsRow title={t("common.loading")} />
        ) : (
          list.agents.map((agent) => (
            <AgentRow key={agent.id} agent={agent} isDefault={agent.id === list.defaultAgentId} />
          ))
        )}
      </SettingsSection>
      <SettingsSection title={t("agents.addSection")}>
        <SettingsRow title={t("agents.addTitle")} description={t("agents.commandHint")}>
          <AgentForm onDone={() => {}} />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
