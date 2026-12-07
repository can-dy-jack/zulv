import type { AgentInfo } from "@zulv/contracts";
import { useState } from "react";
import { cancelAgentInstall, installAgent, removeAgentInstall } from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./AgentsPage.module.css";
import { SettingsRow } from "./primitives.tsx";

/**
 * 安装(照 Dispatch):没装且 zulv 能装就给"安装"按钮(服务端装到 zulv 自己的目录,不装到全局);
 * 装不了或只能自己装就给命令和文档;装过的给"移除"。用户自己装在 PATH 里的什么也不显示。
 */
export function InstallRow({ agent }: { readonly agent: AgentInfo }) {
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
