import type { AgentInfo } from "@zulv/contracts";
import { useEffect, useState } from "react";
import {
  cancelAgentInstall,
  installAgent,
  loadAgentVersions,
  removeAgentInstall,
  upgradeAgent,
  useAgentVersions,
} from "../agents/agents.ts";
import { canUpgradeVersionEntry } from "../agents/agentVersions.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./AgentsPage.module.css";
import { InstallProgress } from "./InstallProgress.tsx";
import { SettingsRow } from "./primitives.tsx";

/**
 * 安装(照 Dispatch):没装且 zulv 能装就给"安装"按钮(服务端装到 zulv 自己的目录,不装到全局);
 * 装不了或只能自己装就给命令和文档;装过的给"升级"(由 zulv 管理时)和"移除"。用户自己装在 PATH 里的什么也不显示。
 */
export function InstallRow({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const setup = agent.setup;
  const versions = useAgentVersions();
  const [pending, setPending] = useState<"install" | "upgrade" | "remove" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const shouldCheckVersion =
    setup !== undefined && setup.managed && setup.canUpgrade === true && agent.enabled;
  useEffect(() => {
    if (!shouldCheckVersion || versions !== null) return;
    void loadAgentVersions(false).catch(() => {});
  }, [shouldCheckVersion, versions]);

  if (setup === undefined) return null;

  const versionEntry = versions?.versions.find((entry) => entry.agentId === agent.id);
  const hasUpgrade = versionEntry !== undefined && canUpgradeVersionEntry(versionEntry, agent);
  const nextVersion =
    versionEntry === undefined
      ? null
      : versionEntry.adapter !== undefined
        ? versionEntry.adapter.latest
        : versionEntry.latest;

  const installing = pending !== null || setup.installing;
  const upgrading = pending === "upgrade" || (setup.installing && setup.managed);
  const run = (kind: "install" | "upgrade" | "remove", action: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    setPending(kind);
    action()
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => {
        setPending(null);
        setConfirming(false);
      });
  };
  const failure = error ?? setup.installError ?? null;
  const pkg = `${setup.package ?? ""}@${setup.version ?? ""}`;

  if (installing)
    return (
      <SettingsRow
        title={t("agents.install.title")}
        description={
          <>
            {t(upgrading ? "agents.install.upgrading" : "agents.install.installing", { pkg })}
            {setup.installProgress !== undefined && (
              <InstallProgress progress={setup.installProgress} />
            )}
          </>
        }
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
              onClick={() => run("install", () => installAgent(agent.id))}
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
        <div className={styles.installActions}>
          {hasUpgrade && (
            <Button
              size="sm"
              variant="outline"
              data-agent-upgrade={agent.id}
              title={nextVersion === null ? undefined : `${setup.version ?? ""} → ${nextVersion}`}
              onClick={() =>
                run("upgrade", async () => {
                  const result = await upgradeAgent(agent.id);
                  setNotice(
                    result.upgraded
                      ? t("agents.install.upgraded", { version: result.version })
                      : t("agents.install.alreadyLatest", { version: result.version }),
                  );
                })
              }
            >
              {t("agents.install.upgrade")}
            </Button>
          )}
          <Button
            size="sm"
            variant={confirming ? "danger" : "ghost"}
            onBlur={() => setConfirming(false)}
            onClick={() =>
              confirming ? run("remove", () => removeAgentInstall(agent.id)) : setConfirming(true)
            }
          >
            {confirming ? t("agents.confirmRemove") : t("agents.install.remove")}
          </Button>
        </div>
      }
    >
      {failure !== null && <div className="form-error">{failure}</div>}
      {failure === null && notice !== null && <div className={styles.installNotice}>{notice}</div>}
    </SettingsRow>
  );
}
