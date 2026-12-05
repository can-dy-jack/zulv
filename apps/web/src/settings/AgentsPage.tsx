import type { AgentInfo, AgentKind, ProbeResult } from "@zulv/contracts";
import { useState } from "react";
import { probeAgent, removeAgent, saveAgent, useAgents } from "../agents.ts";
import { useServerInfo } from "../hooks.ts";
import { useTranslation } from "../i18n/index.ts";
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

function AgentRow({
  agent,
  isDefault,
}: {
  readonly agent: AgentInfo;
  readonly isDefault: boolean;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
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
