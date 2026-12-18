import type { AgentInfo } from "@zulv/contracts";
import { Gauge, RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "../../i18n/index.ts";
import { Button } from "../../ui/Button.tsx";
import {
  ensureAgentQuota,
  fetchAgentQuota,
  useAgentQuotaEntry,
  type QuotaSupport,
} from "../../usage/agentQuotaStore.ts";
import { QuotaCard } from "../../usage/UsageDialog.tsx";
import styles from "./AgentQuotaTab.module.css";

/** 点开额度 Tab 时，60 秒内的缓存直接复用，更旧才自动刷新。 */
const OPEN_MAX_AGE_MS = 60_000;

interface AgentQuotaTabProps {
  readonly agent: AgentInfo;
  readonly support: QuotaSupport;
  readonly onGoOverview: () => void;
}

/** 单个供应商的实时额度查询 Tab：轻量探测按需自动拉取，高成本探测点按钮后才拉取；与对话页共享缓存。 */
export function AgentQuotaTab({ agent, support, onGoOverview }: AgentQuotaTabProps) {
  const { t } = useTranslation();
  const entry = useAgentQuotaEntry(agent.id);

  useEffect(() => {
    if (agent.installed && agent.enabled && support.kind === "auto") {
      ensureAgentQuota(agent.id, OPEN_MAX_AGE_MS);
    }
  }, [agent.id, agent.installed, agent.enabled, support.kind]);

  if (!agent.installed) {
    return (
      <div className={styles.root} data-agent-tab-panel="quota">
        <div className={styles.stateCard}>
          <span className={styles.stateHead}>
            <Gauge size={15} strokeWidth={1.75} aria-hidden />
            <span>{t("agents.quota.title")}</span>
          </span>
          <p className={styles.stateText}>{t("agents.quota.notInstalled")}</p>
          <Button size="sm" onClick={onGoOverview}>
            {t("agents.banner.goInstall")}
          </Button>
        </div>
      </div>
    );
  }

  if (!agent.enabled) {
    return (
      <div className={styles.root} data-agent-tab-panel="quota">
        <div className={styles.stateCard}>
          <span className={styles.stateHead}>
            <Gauge size={15} strokeWidth={1.75} aria-hidden />
            <span>{t("agents.quota.title")}</span>
          </span>
          <p className={styles.stateText}>{t("agents.quota.disabled")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root} data-agent-tab-panel="quota">
      {entry.quota !== null ? (
        <div className={styles.cardWrap}>
          <QuotaCard
            quota={entry.quota}
            refreshing={entry.loading}
            onRefresh={() => fetchAgentQuota(agent.id, true)}
          />
        </div>
      ) : support.kind === "heavy" ? (
        <div className={styles.stateCard}>
          <span className={styles.stateHead}>
            <Gauge size={15} strokeWidth={1.75} aria-hidden />
            <span>{t("agents.quota.title")}</span>
          </span>
          <p className={styles.stateText}>
            {t(`usagePage.heavy.method.${support.method}`, { name: agent.name })}
          </p>
          <Button
            size="sm"
            variant="primary"
            disabled={entry.loading}
            onClick={() => fetchAgentQuota(agent.id)}
          >
            {entry.loading && (
              <RefreshCw size={13} strokeWidth={1.75} className={styles.spinning} aria-hidden />
            )}
            {entry.loading ? t("usagePage.heavy.fetching") : t("usagePage.heavy.fetch")}
          </Button>
        </div>
      ) : entry.loading ? (
        <div className={styles.stateCard}>
          <span className={styles.loadingRow}>
            <RefreshCw size={14} strokeWidth={1.75} className={styles.spinning} aria-hidden />
            <span>{t("common.loading")}</span>
          </span>
        </div>
      ) : (
        <div className={styles.stateCard}>
          <span className={styles.stateHead}>
            <Gauge size={15} strokeWidth={1.75} aria-hidden />
            <span>{t("agents.quota.title")}</span>
          </span>
          <p className={styles.stateText}>{t("agents.quota.idleHint")}</p>
          <Button size="sm" onClick={() => fetchAgentQuota(agent.id, true)}>
            <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
            {t("agents.quota.fetchNow")}
          </Button>
        </div>
      )}

      {entry.failure !== null && (
        <div className={styles.errorBox} role="alert">
          <span>{entry.failure}</span>
          <Button
            size="xs"
            variant="outline"
            disabled={entry.loading}
            onClick={() => fetchAgentQuota(agent.id, true)}
          >
            {t("common.retry")}
          </Button>
        </div>
      )}
    </div>
  );
}
