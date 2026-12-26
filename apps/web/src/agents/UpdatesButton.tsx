import Download from "kubai-icons-react/line/icons/download";
import { LoaderCircle } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "../i18n/index.ts";
import { useConnectionStatus } from "../state/hooks.ts";
import { Tooltip } from "../ui/Tooltip.tsx";
import { loadAgentVersions, useAgents, useAgentVersions, useRunningUpgrades } from "./agents.ts";
import { upgradeCandidates } from "./agentVersions.ts";
import styles from "./UpdatesButton.module.css";

/** 版本列表在服务端有 1 小时缓存;侧栏入口隔这么久再要一次,数字不会一直停在打开页面时。 */
const POLL_MS = 60 * 60_000;

/**
 * 侧栏底部靠右的 Provider 版本入口:下载图标 + 能一键升级的包数(没有就只有图标),
 * 升级进行中换成转圈,悬停写着在升级什么。只给 admin(版本检查和升级都要 admin)。
 */
export function UpdatesButton({ onOpen }: { readonly onOpen: () => void }) {
  const { t } = useTranslation();
  const status = useConnectionStatus();
  const versions = useAgentVersions();
  const agentList = useAgents();
  const running = useRunningUpgrades();

  useEffect(() => {
    if (status !== "open") return;
    void loadAgentVersions(false).catch(() => {});
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadAgentVersions(false).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [status]);

  const agents = useMemo(
    () => new Map((agentList?.agents ?? []).map((agent) => [agent.id, agent])),
    [agentList],
  );
  const count = useMemo(
    () => upgradeCandidates(versions, agents).filter((item) => !running.has(item.key)).length,
    [versions, agents, running],
  );
  // 别的客户端点的升级服务端也知道(`upgrading`),一起算进"正在升级"
  const busy = useMemo(() => {
    const items = new Map<string, { agentId: string; packageId: string | null }>(running);
    for (const entry of versions?.versions ?? [])
      for (const item of entry.packages ?? [])
        if (item.upgrading && !items.has(item.key))
          items.set(item.key, { agentId: entry.agentId, packageId: item.id });
    return [...items.values()];
  }, [running, versions]);
  const upgrading = busy.length > 0;

  const label = (agentId: string, packageId: string | null) => {
    const name = agents.get(agentId)?.name ?? agentId;
    if (packageId !== "acp" && packageId !== "cli") return name;
    const product = versions?.versions
      .find((entry) => entry.agentId === agentId)
      ?.packages?.find((item) => item.id === packageId)?.product;
    return `${name} · ${t(`agentVersions.package.${packageId}`, { product: product ?? name })}`;
  };
  const tooltip = upgrading ? (
    <span className={styles.tip}>
      <span className={styles.tipTitle}>{t("sidebar.updatesRunning")}</span>
      {busy.map((item) => (
        <span key={`${item.agentId}:${item.packageId ?? ""}`}>
          {label(item.agentId, item.packageId)}
        </span>
      ))}
      {count > 0 && <span>{t("sidebar.updatesCount", { count })}</span>}
    </span>
  ) : count > 0 ? (
    t("sidebar.updatesCount", { count })
  ) : (
    t("sidebar.versions")
  );
  const tone = upgrading ? "busy" : count > 0 ? "attention" : "calm";

  return (
    <Tooltip
      side="top"
      align="end"
      trigger={
        <button
          type="button"
          className={styles.button}
          data-tone={tone}
          data-agent-versions-trigger
          aria-label={
            upgrading
              ? `${t("sidebar.updatesRunning")}: ${busy.map((item) => label(item.agentId, item.packageId)).join(", ")}`
              : count > 0
                ? t("sidebar.updatesCount", { count })
                : t("sidebar.versions")
          }
          aria-busy={upgrading || undefined}
          onClick={onOpen}
        >
          <span className={styles.icon} aria-hidden>
            {upgrading ? (
              <LoaderCircle size={15} strokeWidth={2} className={styles.spinner} />
            ) : (
              <Download size={15} strokeWidth={2} trigger="auto" />
            )}
          </span>
          {count > 0 && (
            <span key={count} className={styles.count}>
              {count}
            </span>
          )}
        </button>
      }
    >
      {tooltip}
    </Tooltip>
  );
}
