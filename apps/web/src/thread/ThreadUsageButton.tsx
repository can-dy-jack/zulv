import Gauge from "kubai-icons-react/line/icons/gauge";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useAgents } from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import {
  ensureAgentQuota,
  fetchAgentQuota,
  loadQuotaTargets,
  useAgentQuotaEntry,
  useQuotaSupport,
} from "../usage/agentQuotaStore.ts";
import { quotaSummary } from "../usage/quotaSummary.ts";
import { QuotaCard } from "../usage/UsageDialog.tsx";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { useThreadViewPrefs } from "./threadViewPrefs.ts";
import styles from "./ThreadUsageButton.module.css";

/** 自动查的结果多久内算新(同一个 agent 的多个对话共用)。 */
const AUTO_MAX_AGE_MS = 5 * 60_000;
/** 点开弹窗时,比这个旧的就重查一次(服务端自己也缓存 1 分钟)。 */
const OPEN_MAX_AGE_MS = 60_000;

interface ThreadUsageButtonProps {
  /** 这个对话现在用的 agent(最近一次选的)。 */
  readonly agentId: string | null;
  /** 对话里已经有内容才自动查;空对话只在点开时才查,不白发请求。 */
  readonly autoFetch: boolean;
  /** 每完成一个回合加一:用量变了,自动查的结果过了 `AUTO_MAX_AGE_MS` 就跟着更新。 */
  readonly settledRuns: number;
}

/**
 * 对话右上角的"用量"入口:只看这个对话在用的 agent。按钮上是最紧的那个窗口还剩多少(没有窗口就是余额),
 * 点开是这个 agent 的完整用量卡片。轻量探测对话有内容后自动查;成本高的(读终端界面)只在点"获取"时才查。
 */
export function ThreadUsageButton({ agentId, autoFetch, settledRuns }: ThreadUsageButtonProps) {
  const { t } = useTranslation();
  const enabled = useThreadViewPrefs().usage;
  const [open, setOpen] = useState(false);
  const support = useQuotaSupport(agentId);
  const entry = useAgentQuotaEntry(agentId);
  const agent = useAgents()?.agents.find((item) => item.id === agentId);
  const name = agent?.name ?? agentId ?? "";

  useEffect(() => {
    if (enabled && agentId !== null) loadQuotaTargets();
  }, [enabled, agentId]);
  useEffect(() => {
    if (enabled && agentId !== null && autoFetch && support.kind === "auto")
      ensureAgentQuota(agentId, AUTO_MAX_AGE_MS);
  }, [enabled, agentId, autoFetch, support.kind, settledRuns]);

  if (!enabled || agentId === null || support.kind === "none" || support.kind === "unknown")
    return null;

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next && support.kind === "auto") ensureAgentQuota(agentId, OPEN_MAX_AGE_MS);
  };
  const summary = quotaSummary(entry.quota);
  const problem =
    entry.failure !== null ||
    entry.quota?.status === "error" ||
    entry.quota?.status === "unauthenticated";
  const label = t("thread.usage.label", { name });
  const hint =
    summary?.kind === "remaining"
      ? `${label} · ${t("usagePage.remainingPercent", { percent: summary.percent })}`
      : summary?.kind === "balance"
        ? `${label} · ${
            summary.windowExhausted === true
              ? t("thread.usage.windowExhausted", { balance: summary.balance })
              : summary.balance
          }`
        : label;

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      align="end"
      trigger={
        <span className={styles.slot}>
          <Tooltip
            side="bottom"
            trigger={
              <Button
                variant="ghost"
                className={styles.button}
                aria-label={label}
                aria-pressed={open}
                data-thread-usage
                data-level={summary?.level}
                data-problem={problem || undefined}
              >
                {entry.loading && entry.quota === null ? (
                  <RefreshCw size={16} strokeWidth={1.75} className={styles.spinning} aria-hidden />
                ) : problem ? (
                  <AlertCircle size={16} strokeWidth={1.75} aria-hidden />
                ) : (
                  <Gauge size={16} strokeWidth={1.75} trigger="auto" />
                )}
                {summary !== null && (
                  <span className={styles.summary}>
                    {summary.kind === "remaining" ? `${summary.percent}%` : summary.balance}
                  </span>
                )}
              </Button>
            }
          >
            {hint}
          </Tooltip>
        </span>
      }
    >
      <div className={styles.popup} data-thread-usage-popup>
        {entry.quota !== null ? (
          <QuotaCard
            quota={entry.quota}
            flat
            refreshing={entry.loading}
            onRefresh={() => fetchAgentQuota(agentId, true)}
          />
        ) : support.kind === "heavy" ? (
          <div className={styles.heavy}>
            <p className={styles.note}>{t(`usagePage.heavy.method.${support.method}`, { name })}</p>
            <Button
              size="sm"
              variant="outline"
              disabled={entry.loading}
              onClick={() => fetchAgentQuota(agentId)}
            >
              {entry.loading ? (
                <RefreshCw size={12} strokeWidth={1.75} className={styles.spinning} aria-hidden />
              ) : null}
              {entry.loading ? t("usagePage.heavy.fetching") : t("usagePage.heavy.fetch")}
            </Button>
          </div>
        ) : (
          <p className={styles.note}>{t("common.loading")}</p>
        )}
        {entry.failure !== null && (
          <p className={styles.note} data-tone="danger">
            {entry.failure}
          </p>
        )}
      </div>
    </Popover>
  );
}
