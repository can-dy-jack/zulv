import type { AgentInfo } from "@zulv/contracts";
import { RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { getAgentEnv, removeAgent, saveAgent, setAgentEnv } from "../../agents/agents.ts";
import { useTranslation } from "../../i18n/index.ts";
import { errorText } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyIcon } from "../../ui/CopyIcon.tsx";
import { useCopied } from "../../ui/useCopied.ts";
import { envFromRows, envRows, type EnvRow } from "../addProvider.ts";
import { EnvEditor } from "../EnvEditor.tsx";
import { SettingsRow } from "../primitives.tsx";
import { envEquals } from "./agentFilters.ts";
import styles from "./AgentAdvancedTab.module.css";

interface AgentAdvancedTabProps {
  readonly agent: AgentInfo;
  readonly onRemoved: () => void;
}

/** 高级 Tab：启动命令（复制/自定义命令编辑）、环境变量（含脏状态提示）与独立危险操作区。 */
export function AgentAdvancedTab({ agent, onRemoved }: AgentAdvancedTabProps) {
  const { t } = useTranslation();
  const command = agent.command.join(" ");
  const canEditCommand = agent.source === "command";
  const [editingCmd, setEditingCmd] = useState(false);
  const [draftCmd, setDraftCmd] = useState(command);
  const [savingCmd, setSavingCmd] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);
  const [copied, copy] = useCopied();

  const [savedEnv, setSavedEnv] = useState<Readonly<Record<string, string>> | null>(null);
  const [rows, setRows] = useState<ReadonlyArray<EnvRow> | null>(null);
  const [savingEnv, setSavingEnv] = useState(false);
  const [envSaved, setEnvSaved] = useState(false);
  const [envError, setEnvError] = useState<string | null>(null);

  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    setEditingCmd(false);
    setDraftCmd(agent.command.join(" "));
    setCmdError(null);
  }, [agent.id, command]);

  useEffect(() => {
    let current = true;
    setRows(null);
    setSavedEnv(null);
    setEnvSaved(false);
    setEnvError(null);
    getAgentEnv(agent.id).then(
      (env) => {
        if (!current) return;
        setSavedEnv(env);
        setRows(envRows(env));
      },
      (reason: unknown) => current && setEnvError(errorText(reason)),
    );
    return () => {
      current = false;
    };
  }, [agent.id]);

  const submitCommand = async () => {
    setCmdError(null);
    setSavingCmd(true);
    try {
      await saveAgent({
        agentId: agent.id,
        name: agent.name,
        kind: agent.kind,
        command: draftCmd,
      });
      setEditingCmd(false);
    } catch (reason) {
      setCmdError(errorText(reason));
    } finally {
      setSavingCmd(false);
    }
  };

  const parsedEnv = rows === null ? null : envFromRows(rows);
  const envDirty =
    savedEnv !== null &&
    parsedEnv !== null &&
    (parsedEnv.problem !== null || !envEquals(parsedEnv.env, savedEnv));

  const saveEnv = async () => {
    if (rows === null) return;
    const parsed = envFromRows(rows);
    if (parsed.problem !== null) {
      setEnvError(t(parsed.problem === "name" ? "agents.env.invalidName" : "agents.env.duplicate"));
      return;
    }
    setSavingEnv(true);
    setEnvError(null);
    try {
      await setAgentEnv(agent.id, parsed.env);
      setSavedEnv(parsed.env);
      setRows(envRows(parsed.env));
      setEnvSaved(true);
    } catch (reason) {
      setEnvError(errorText(reason));
    } finally {
      setSavingEnv(false);
    }
  };

  const performRemove = async () => {
    setRemoving(true);
    setRemoveError(null);
    try {
      await removeAgent(agent.id);
      onRemoved();
    } catch (reason) {
      setRemoveError(errorText(reason));
      setConfirming(false);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className={styles.root} data-agent-tab-panel="advanced">
      <div className={styles.card}>
        <SettingsRow
          title={t("agents.command")}
          description={t("agents.advanced.commandHint")}
          control={
            canEditCommand && !editingCmd ? (
              <Button size="sm" variant="ghost" onClick={() => setEditingCmd(true)}>
                {t("agents.edit")}
              </Button>
            ) : undefined
          }
        >
          {editingCmd ? (
            <form
              className={styles.form}
              onSubmit={(event) => {
                event.preventDefault();
                void submitCommand();
              }}
            >
              <input
                aria-label={t("agents.command")}
                placeholder={t(
                  agent.kind === "pi" ? "agents.commandPlaceholderPi" : "agents.commandPlaceholder",
                )}
                value={draftCmd}
                spellCheck={false}
                onChange={(event) => setDraftCmd(event.target.value)}
              />
              <div className={styles.actions}>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={savingCmd || draftCmd.trim() === ""}
                >
                  {t("agents.save")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditingCmd(false);
                    setDraftCmd(command);
                    setCmdError(null);
                  }}
                >
                  {t("common.cancel")}
                </Button>
              </div>
              {cmdError !== null && <div className="form-error">{cmdError}</div>}
            </form>
          ) : (
            <div className={styles.commandBox}>
              <code className={styles.commandCode}>
                {command === "" ? t("agents.demoHint") : command}
              </code>
              {command !== "" && (
                <Button
                  size="xs"
                  variant="ghost"
                  icon
                  aria-label={t("agents.install.copy")}
                  title={t("agents.install.copy")}
                  onClick={() => copy(command)}
                >
                  <CopyIcon copied={copied} size={13} />
                </Button>
              )}
            </div>
          )}
        </SettingsRow>

        <SettingsRow title={t("agents.env.title")} description={t("agents.env.hint")}>
          {rows === null ? (
            <span className={styles.loadingText}>{t("common.loading")}</span>
          ) : (
            <div className={styles.envBody}>
              <EnvEditor
                rows={rows}
                disabled={savingEnv}
                onChange={(next) => {
                  setRows(next);
                  setEnvSaved(false);
                  setEnvError(null);
                }}
              />
              <div className={styles.actions}>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={savingEnv || !envDirty}
                  onClick={() => void saveEnv()}
                >
                  {t("agents.save")}
                </Button>
                {envDirty && <span className={styles.dirtyHint}>{t("agents.unsaved")}</span>}
                {!envDirty && envSaved && (
                  <span className={styles.savedHint}>{t("agents.env.saved")}</span>
                )}
              </div>
            </div>
          )}
          {envError !== null && <div className="form-error">{envError}</div>}
        </SettingsRow>
      </div>

      {agent.id !== "demo" && (
        <div className={styles.dangerCard} data-agent-danger-zone="">
          <SettingsRow
            title={
              agent.builtin ? t("agents.advanced.resetTitle") : t("agents.advanced.removeTitle")
            }
            description={
              agent.builtin
                ? t("agents.advanced.resetDescription")
                : agent.profile?.mode === "managed"
                  ? t("agents.removeManagedTitle")
                  : t("agents.advanced.removeDescription")
            }
            control={
              <Button
                size="sm"
                variant={confirming ? "danger" : "outline"}
                disabled={removing}
                data-agent-danger-action=""
                onClick={() => (confirming ? void performRemove() : setConfirming(true))}
                onBlur={() => setConfirming(false)}
              >
                {agent.builtin ? (
                  <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
                ) : (
                  <Trash2 size={13} strokeWidth={1.75} aria-hidden />
                )}
                {confirming
                  ? agent.builtin
                    ? t("agents.confirmReset")
                    : t("agents.confirmRemove")
                  : agent.builtin
                    ? t("agents.reset")
                    : t("common.delete")}
              </Button>
            }
          >
            {removeError !== null && <div className="form-error">{removeError}</div>}
          </SettingsRow>
        </div>
      )}
    </div>
  );
}
