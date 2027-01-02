import type { AgentInfo, AgentProfile } from "@zulv/contracts";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { setAgentProfile } from "../../agents/agents.ts";
import { useDateTimeFormat } from "../../i18n/format.ts";
import { useTranslation } from "../../i18n/index.ts";
import { errorText } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { profileEquals, validateProfile } from "../addProvider.ts";
import { AgentAuthSection } from "../AgentAuthSection.tsx";
import { ImportAccountsDialog } from "../ImportAccountsDialog.tsx";
import { InstallRow } from "../InstallRow.tsx";
import { ProfileEditor } from "../ProfileEditor.tsx";
import { SettingsRow } from "../primitives.tsx";
import { formatAgentAccount, isSimulatedAgent } from "./agentFilters.ts";
import styles from "./AgentOverviewTab.module.css";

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
      <div className={styles.profileBody}>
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
            {dirty && <span className={styles.dirtyHint}>{t("agents.unsaved")}</span>}
            {!dirty && saved && (
              <span className={styles.savedHint}>{t("agents.profile.saved")}</span>
            )}
          </div>
        )}
        {error !== null && <div className="form-error">{error}</div>}
      </div>
    </SettingsRow>
  );
}

function ImportSection({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (agent.isolation?.canImportAccounts !== true) return null;
  return (
    <SettingsRow
      title={t("agents.import.title")}
      description={t("agents.import.hint")}
      control={
        <Button size="sm" disabled={!agent.installed} onClick={() => setOpen(true)}>
          {t("agents.import.open")}
        </Button>
      }
    >
      {open && (
        <ImportAccountsDialog base={agent.base ?? agent.id} onClose={() => setOpen(false)} />
      )}
    </SettingsRow>
  );
}

interface AgentOverviewTabProps {
  readonly agent: AgentInfo;
  readonly checking: boolean;
  readonly onRefresh: () => void;
}

/** 概览与账号 Tab：运行状态指标卡、安装/升级、账号登录与账号隔离策略。 */
export function AgentOverviewTab({ agent, checking, onRefresh }: AgentOverviewTabProps) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const account = formatAgentAccount(agent);

  const authSummary =
    agent.auth === "authenticated"
      ? account === null
        ? t("agents.authYes")
        : account
      : agent.auth === "unauthenticated"
        ? t("agents.authNo")
        : t("agents.authUnknown");

  return (
    <div className={styles.root} data-agent-tab-panel="overview">
      <section className={styles.metricsCard}>
        <div className={styles.metricsHead}>
          <span className={styles.metricsTitle}>{t("agents.status")}</span>
          <Button
            size="xs"
            variant="ghost"
            disabled={checking || !agent.enabled || !agent.installed}
            onClick={onRefresh}
          >
            <RefreshCw size={12} strokeWidth={1.8} aria-hidden />
            {checking ? t("agents.refreshing") : t("agents.refresh")}
          </Button>
        </div>

        <div className={styles.metricsGrid}>
          <div className={styles.metric}>
            <span className={styles.metricLabel}>{t("agents.overview.versionLabel")}</span>
            <span className={styles.metricValue}>
              {agent.version === null ? "—" : agent.version}
            </span>
          </div>
          <div className={styles.metric}>
            <span className={styles.metricLabel}>{t("agents.overview.accountLabel")}</span>
            <span className={styles.metricValue} title={authSummary}>
              {authSummary}
            </span>
          </div>
          <div className={styles.metric}>
            <span className={styles.metricLabel}>{t("agents.overview.checkedLabel")}</span>
            <span className={styles.metricValue}>
              {agent.checkedAt === null
                ? t("agents.neverChecked")
                : formatDateTime(agent.checkedAt)}
            </span>
          </div>
        </div>

        {isSimulatedAgent(agent) && (
          <div className={styles.metricNote}>{t("agents.simulatedHint")}</div>
        )}
        {agent.message !== undefined && agent.installed && agent.enabled && (
          <div className={styles.metricNote}>{agent.message}</div>
        )}
        {agent.capabilities.approvals === false && (
          <div className={styles.metricNote}>{t("agents.approvalsOff")}</div>
        )}
      </section>

      <div className={styles.card}>
        <InstallRow agent={agent} />
        <AgentAuthSection agent={agent} />
        <ProfileSection agent={agent} />
        <ImportSection agent={agent} />
      </div>
    </div>
  );
}
