import type { AgentQuotaSnapshot, QuotaBudgetInfo, QuotaWindow } from "@zulv/contracts";
import { AlertCircle, ExternalLink, Gauge, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import Masonry from "react-responsive-masonry";
import { useAgents } from "../agents/agents.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { i18n, useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import styles from "./UsageDialog.module.css";
import { useColumnCount } from "./useColumnCount.ts";

/** 卡片再宽也不超过这个:只有一两个 agent 时不会被拉成整行那么宽。 */
const MAX_CARD_WIDTH = 560;

interface UsageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

function barLevel(usedPercent: number): "normal" | "warn" | "high" {
  if (usedPercent >= 95) return "high";
  if (usedPercent >= 80) return "warn";
  return "normal";
}

function WindowMeter({ window }: { readonly window: QuotaWindow }) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const used = Math.min(100, Math.max(0, Math.round(window.usedPercent)));
  const remaining = Math.max(0, 100 - used);
  // 按点数计的额度(Kiro):显示剩多少点、用了多少 / 总量,进度条仍按百分比画
  const amounts =
    window.used !== undefined &&
    window.used !== null &&
    window.limit !== undefined &&
    window.limit !== null
      ? { used: window.used, limit: window.limit }
      : null;
  const amount = new Intl.NumberFormat(
    i18n.language,
    window.unit === "usd"
      ? { style: "currency", currency: "USD", maximumFractionDigits: 2 }
      : { maximumFractionDigits: 2 },
  );

  let label: string;
  const mins = window.windowDurationMins;
  if (window.id !== undefined) {
    label = t(`usagePage.window.${window.id}`);
  } else if (amounts !== null) {
    label = t("usagePage.planCredits");
  } else if (mins === null || mins <= 0) {
    label = t("usagePage.windowDefault");
  } else if (mins >= 1440 && mins % 1440 === 0) {
    label = t("usagePage.windowDays", { days: mins / 1440 });
  } else if (mins >= 60 && mins % 60 === 0) {
    label = t("usagePage.windowHours", { hours: mins / 60 });
  } else {
    label = t("usagePage.windowMins", { mins });
  }

  return (
    <div className={styles.windowRow}>
      <div className={styles.windowHead}>
        <span className={styles.windowLabel}>
          {label}
          {window.limited === true && (
            <span className={styles.limited}>{t("usagePage.limited")}</span>
          )}
        </span>
        {amounts !== null ? (
          <span className={styles.windowMetrics}>
            <span className={styles.windowRemaining} data-level={barLevel(used)}>
              {t("usagePage.creditsRemaining", {
                amount: amount.format(Math.max(0, amounts.limit - amounts.used)),
              })}
            </span>
            <span>
              (
              {t("usagePage.creditsUsedOf", {
                used: amount.format(amounts.used),
                limit: amount.format(amounts.limit),
              })}
              )
            </span>
          </span>
        ) : (
          <span className={styles.windowMetrics}>
            <span className={styles.windowRemaining} data-level={barLevel(used)}>
              {t("usagePage.remainingPercent", { percent: remaining })}
            </span>
            <span>({t("usagePage.usedPercent", { percent: used })})</span>
          </span>
        )}
      </div>
      <div className={styles.barTrack} aria-hidden>
        <div
          className={styles.barFill}
          data-level={barLevel(used)}
          data-empty={used === 0 || undefined}
          style={{ width: `${used}%` }}
        />
      </div>
      {window.resetsAt !== null && (
        <span className={styles.windowReset}>
          {t("usagePage.resetsAt", { time: formatDateTime(window.resetsAt * 1000) })}
        </span>
      )}
      {window.budget !== undefined && <BudgetNotes budget={window.budget} money={amount} />}
    </div>
  );
}

/** 预算的口径:算谁的、算哪些模型、各花了多少。 */
function BudgetNotes({
  budget,
  money,
}: {
  readonly budget: QuotaBudgetInfo;
  readonly money: Intl.NumberFormat;
}) {
  const { t } = useTranslation();
  const notes = [
    t(budget.scope === "each" ? "usagePage.budget.each" : "usagePage.budget.combined"),
    ...(budget.shared ? [t("usagePage.budget.shared")] : []),
    ...(budget.coverage === "all"
      ? [t("usagePage.budget.all")]
      : [
          t(budget.per === "model" ? "usagePage.budget.perModel" : "usagePage.budget.perSet"),
          ...(budget.vendors.length === 0
            ? []
            : [t("usagePage.budget.vendors", { vendors: budget.vendors.join(", ") })]),
          ...(budget.inputPriceAtLeast === null
            ? []
            : [
                t("usagePage.budget.price", {
                  price: money.format(budget.inputPriceAtLeast),
                }),
              ]),
        ]),
  ];
  return (
    <div className={styles.budgetNotes}>
      <span>{notes.join(" · ")}</span>
      {budget.models.length > 0 && (
        <ul className={styles.budgetModels}>
          {budget.models.map((model) => (
            <li key={model.name}>
              <span>{model.name}</span>
              {model.spent !== null && <span>{money.format(model.spent)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 卡片右上角的单独刷新:只重查这一个 agent,查询中转圈并禁用。 */
function RefreshAgentButton({
  name,
  refreshing,
  onRefresh,
}: {
  readonly name: string;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const label = t("usagePage.refreshAgent", { name });
  return (
    <Button
      variant="ghost"
      size="xs"
      icon
      disabled={refreshing}
      aria-label={label}
      title={label}
      onClick={onRefresh}
    >
      <RefreshCw
        size={12}
        strokeWidth={1.75}
        className={refreshing ? styles.spinning : undefined}
        aria-hidden
      />
    </Button>
  );
}

function QuotaCard({
  quota,
  refreshing = false,
  onRefresh,
}: {
  readonly quota: AgentQuotaSnapshot;
  /** 已经有上一次的结果,正在重新查。 */
  readonly refreshing?: boolean;
  readonly onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const { formatTime } = useDateTimeFormat();
  const agentList = useAgents();
  const agent = agentList?.agents.find((item) => item.id === quota.agentId);
  const displayName = agent?.name ?? quota.agentId;
  const iconAgent = agent ?? { id: quota.agentId, name: displayName, command: [quota.provider] };

  let badgeText: string | null = null;
  let badgeTone: "neutral" | "warning" | "danger" = "neutral";
  if (quota.status === "unauthenticated") {
    badgeText = t("usagePage.unauthenticated");
    badgeTone = "warning";
  } else if (quota.status === "error") {
    badgeText = t("usagePage.errorStatus");
    badgeTone = "danger";
  } else if (quota.status === "unsupported") {
    badgeText = t("usagePage.unsupported");
  } else if (quota.accountType === "apiKey") {
    badgeText = t("usagePage.apiKeyMode");
  } else if (quota.planType) {
    badgeText = quota.planType;
  }

  const windows = [quota.primary, quota.secondary, ...(quota.extra ?? [])].filter(
    (item): item is QuotaWindow => item !== undefined && item !== null,
  );

  return (
    <article className={styles.card}>
      <div className={styles.cardHead}>
        <div className={styles.agentIdentity}>
          <ProviderIcon agent={iconAgent} size="lg" />
          <div className={styles.agentMeta}>
            <span className={styles.agentName}>{displayName}</span>
            {quota.email && <span className={styles.agentSub}>{quota.email}</span>}
          </div>
        </div>
        <div className={styles.cardHeadEnd}>
          {badgeText !== null && (
            <span className={styles.badge} data-tone={badgeTone}>
              {badgeText}
            </span>
          )}
          <RefreshAgentButton name={displayName} refreshing={refreshing} onRefresh={onRefresh} />
        </div>
      </div>

      {quota.status === "ok" && quota.accountType === "apiKey" && (
        <p className={styles.note}>{t("usagePage.apiKeyHint")}</p>
      )}

      {quota.status === "unauthenticated" && (
        <p className={styles.note}>{t("usagePage.unauthenticatedHint")}</p>
      )}

      {quota.status === "error" && (
        <p className={styles.note} data-tone="danger">
          {quota.message ?? t("usagePage.loadError")}
        </p>
      )}

      {quota.status === "ok" && windows.length > 0 && (
        <div className={styles.windows}>
          {windows.map((win, index) => (
            <WindowMeter
              key={`${win.id ?? win.windowDurationMins ?? index}-${index}`}
              window={win}
            />
          ))}
        </div>
      )}

      {quota.status === "ok" && quota.credits?.hasCredits && (
        <div className={styles.creditsRow}>
          <span className={styles.creditsLabel}>{t("usagePage.credits")}</span>
          <span className={styles.creditsValue}>
            {quota.credits.unlimited
              ? t("usagePage.creditsUnlimited")
              : (quota.credits.balance ?? "—")}
          </span>
        </div>
      )}

      <div className={styles.cardFoot}>
        {quota.workspace != null && (
          <a
            className={styles.workspaceLink}
            href={quota.workspace.url}
            target="_blank"
            rel="noreferrer"
          >
            {quota.workspace.name === null
              ? t("usagePage.workspaceUsage")
              : t("usagePage.workspaceNamed", { name: quota.workspace.name })}
            <ExternalLink size={11} strokeWidth={1.75} aria-hidden />
          </a>
        )}
        <span>{t("usagePage.updatedAt", { time: formatTime(quota.checkedAt) })}</span>
      </div>
    </article>
  );
}

/** 还没查回来的 agent:先把名字和图标摆出来,查到了再换成真正的卡片。 */
function PendingCard({
  agentId,
  failure,
  onRefresh,
}: {
  readonly agentId: string;
  readonly failure: string | null;
  readonly onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const agent = useAgents()?.agents.find((item) => item.id === agentId);
  const name = agent?.name ?? agentId;
  return (
    <article className={styles.card}>
      <div className={styles.cardHead}>
        <div className={styles.agentIdentity}>
          <ProviderIcon agent={agent ?? { id: agentId, name, command: [] }} size="lg" />
          <div className={styles.agentMeta}>
            <span className={styles.agentName}>{name}</span>
          </div>
        </div>
        <div className={styles.cardHeadEnd}>
          {failure !== null && (
            <span className={styles.badge} data-tone="danger">
              {t("usagePage.errorStatus")}
            </span>
          )}
          <RefreshAgentButton name={name} refreshing={failure === null} onRefresh={onRefresh} />
        </div>
      </div>
      <p className={styles.note} data-tone={failure === null ? undefined : "danger"}>
        {failure ?? t("common.loading")}
      </p>
    </article>
  );
}

/** 弹窗里一个 agent 的状态:最近一次的结果(可能还没有)、是不是正在查、这次查失败的原因。 */
interface QuotaRow {
  readonly agentId: string;
  readonly quota: AgentQuotaSnapshot | null;
  readonly loading: boolean;
  readonly failure: string | null;
}

/** 各 agent 的余额/额度弹窗。 */
export function UsageDialog({ open, onOpenChange }: UsageDialogProps) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<ReadonlyArray<QuotaRow> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const agentSeq = useRef(new Map<string, number>());
  const rowsRef = useRef<ReadonlyArray<QuotaRow> | null>(null);
  const loading = rows?.some((row) => row.loading) ?? error === null;
  const [listRef, columns] = useColumnCount();

  const patchRow = useCallback((agentId: string, patch: Partial<QuotaRow>) => {
    setRows((current) => {
      const next =
        current?.map((row) => (row.agentId === agentId ? { ...row, ...patch } : row)) ?? null;
      rowsRef.current = next;
      return next;
    });
  }, []);

  // 查一个 agent:每个 agent 各有自己的序号,单独刷新和全部刷新同时进行时,旧结果不会盖掉新结果
  const queryAgent = useCallback(
    (agentId: string, refresh: boolean) => {
      const seq = (agentSeq.current.get(agentId) ?? 0) + 1;
      agentSeq.current.set(agentId, seq);
      patchRow(agentId, { loading: true, failure: null });
      connection.request("getAgentQuotas", { agentId, refresh }).then(
        (result) => {
          if (agentSeq.current.get(agentId) !== seq) return;
          patchRow(agentId, { quota: result.quotas[0] ?? null, loading: false, failure: null });
        },
        (reason: unknown) => {
          if (agentSeq.current.get(agentId) !== seq) return;
          patchRow(agentId, {
            loading: false,
            failure: reason instanceof Error ? reason.message : t("usagePage.loadError"),
          });
        },
      );
    },
    [patchRow, t],
  );

  // 先问哪些 agent 能查(不起进程,马上有),再一个个并行去查:谁先回来谁先显示,不用等最慢的
  const loadQuotas = useCallback(
    async (refresh: boolean) => {
      const seq = ++requestSeq.current;
      setError(null);
      try {
        const { agentIds } = await connection.request("getAgentQuotaTargets", {});
        if (seq !== requestSeq.current) return;
        const previous = new Map(rowsRef.current?.map((row) => [row.agentId, row.quota]) ?? []);
        const initial = agentIds.map((agentId): QuotaRow => ({
          agentId,
          quota: previous.get(agentId) ?? null,
          loading: true,
          failure: null,
        }));
        rowsRef.current = initial;
        setRows(initial);
        for (const agentId of agentIds) queryAgent(agentId, refresh);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(err instanceof Error ? err.message : t("usagePage.loadError"));
      }
    },
    [queryAgent, t],
  );

  useEffect(() => {
    if (!open) return;
    void loadQuotas(false);
  }, [open, loadQuotas]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("usagePage.title")} variant="settings">
      <div className={styles.root}>
        <header className={styles.header}>
          <h2 className={styles.title}>{t("usagePage.title")}</h2>
          <div className={styles.headerActions}>
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              aria-label={t("usagePage.refresh")}
              onClick={() => void loadQuotas(true)}
            >
              <RefreshCw
                size={14}
                strokeWidth={1.75}
                className={loading ? styles.spinning : undefined}
                aria-hidden
              />
              {loading ? t("usagePage.refreshing") : t("usagePage.refresh")}
            </Button>
            <DialogClose>
              <Button variant="ghost" icon aria-label={t("common.close")}>
                <X size={16} strokeWidth={1.75} aria-hidden />
              </Button>
            </DialogClose>
          </div>
        </header>
        <div className={styles.body}>
          {error !== null && rows !== null && (
            <p className={styles.note} data-tone="danger">
              {error}
            </p>
          )}
          {error !== null && rows === null && (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon} data-tone="danger" aria-hidden>
                <AlertCircle size={20} strokeWidth={1.6} aria-hidden />
              </span>
              <p className={styles.emptyText}>{error}</p>
            </div>
          )}
          {error === null && rows === null && (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon} aria-hidden>
                <RefreshCw size={20} strokeWidth={1.6} className={styles.spinning} aria-hidden />
              </span>
              <p className={styles.emptyText}>{t("common.loading")}</p>
            </div>
          )}
          {rows !== null && rows.length === 0 && (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon} aria-hidden>
                <Gauge size={20} strokeWidth={1.6} aria-hidden />
              </span>
              <p className={styles.emptyText}>{t("usagePage.empty")}</p>
            </div>
          )}
          {rows !== null && rows.length > 0 && (
            <div ref={listRef} className={styles.list}>
              <Masonry
                columnsCount={Math.min(columns, rows.length)}
                gutter="var(--space-3)"
                style={{
                  maxWidth: `calc(${Math.min(columns, rows.length)} * ${MAX_CARD_WIDTH}px)`,
                }}
              >
                {rows.map((row) => (
                  <div key={row.agentId} className={styles.cardWithNote}>
                    {row.quota === null ? (
                      <PendingCard
                        agentId={row.agentId}
                        failure={row.failure}
                        onRefresh={() => queryAgent(row.agentId, true)}
                      />
                    ) : (
                      <>
                        <QuotaCard
                          quota={row.quota}
                          refreshing={row.loading}
                          onRefresh={() => queryAgent(row.agentId, true)}
                        />
                        {row.failure !== null && (
                          <p className={styles.note} data-tone="danger">
                            {row.failure}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </Masonry>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
