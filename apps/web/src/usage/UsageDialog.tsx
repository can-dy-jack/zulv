import type {
  AgentQuotaSnapshot,
  QuotaBudgetInfo,
  QuotaCheckin,
  QuotaMethod,
  QuotaWindow,
} from "@zulv/contracts";
import { AlertCircle, ChevronRight, ExternalLink, Gauge, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import Masonry from "react-responsive-masonry";
import { useAgents } from "../agents/agents.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { i18n, useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { useScopes } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./UsageDialog.module.css";
import { barLevel } from "./quotaSummary.ts";
import { useColumnCount } from "./useColumnCount.ts";

/** 卡片再宽也不超过这个:只有一两个 agent 时不会被拉成整行那么宽。 */
const MAX_CARD_WIDTH = 560;

interface UsageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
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
    // 各模型的每周额度(Claude):`label` 是模型名
    label = t(`usagePage.window.${window.id}`, { model: window.label ?? "" });
  } else if (window.label !== undefined && window.label !== null && window.label.trim() !== "") {
    label = window.label;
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

  const models =
    window.models === undefined || window.models.length === 0
      ? undefined
      : t("usagePage.windowModels", {
          models: new Intl.ListFormat(i18n.language).format(window.models),
        });

  return (
    <div className={styles.windowRow}>
      <div className={styles.windowHead}>
        <span className={styles.windowLabel} title={models}>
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
      <div
        className={styles.barTrack}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used}
      >
        <div
          className={styles.barFill}
          data-level={barLevel(used)}
          data-empty={used === 0 || undefined}
          style={{ width: `${used}%` }}
        />
      </div>
      {window.expiresAt !== undefined && window.expiresAt !== null ? (
        <span className={styles.windowReset}>
          {t("usagePage.expiresAt", { time: formatDateTime(window.expiresAt * 1000) })}
        </span>
      ) : (
        window.resetsAt !== null && (
          <span className={styles.windowReset}>
            {t("usagePage.resetsAt", { time: formatDateTime(window.resetsAt * 1000) })}
          </span>
        )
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

/** 每日签到:今天签过显示结果,没签显示"签到"按钮;领完重新查这个 agent 的额度。 */
function CheckinRow({
  agentId,
  checkin,
  onDone,
}: {
  readonly agentId: string;
  readonly checkin: QuotaCheckin;
  readonly onDone: () => void;
}) {
  const { t } = useTranslation();
  const canWrite = useScopes().has("write");
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const claim = () => {
    setClaiming(true);
    setError(null);
    connection.request("claimAgentCheckin", { agentId }).then(
      () => {
        setClaiming(false);
        onDone();
      },
      (reason: unknown) => {
        setClaiming(false);
        setError(reason instanceof Error ? reason.message : t("usagePage.checkin.failed"));
      },
    );
  };
  const streak =
    checkin.streakDays > 0
      ? ` · ${t("usagePage.checkin.streak", { days: checkin.streakDays })}`
      : "";
  return (
    <>
      <div className={styles.creditsRow}>
        <span className={styles.creditsLabel}>{t("usagePage.checkin.label")}</span>
        <span className={styles.checkinEnd}>
          <span className={styles.creditsValue}>
            {(checkin.checkedInToday
              ? t("usagePage.checkin.done", { credit: checkin.todayCredit })
              : t("usagePage.checkin.pending")) + streak}
          </span>
          {!checkin.checkedInToday && canWrite && (
            <Button size="xs" variant="outline" disabled={claiming} onClick={claim}>
              {claiming ? (
                <RefreshCw size={12} strokeWidth={1.75} className={styles.spinning} aria-hidden />
              ) : null}
              {claiming ? t("usagePage.checkin.claiming") : t("usagePage.checkin.claim")}
            </Button>
          )}
        </span>
      </div>
      {error !== null && (
        <p className={styles.note} data-tone="danger">
          {error}
        </p>
      )}
    </>
  );
}

export function QuotaCard({
  quota,
  refreshing = false,
  flat = false,
  onRefresh,
}: {
  readonly quota: AgentQuotaSnapshot;
  /** 已经有上一次的结果,正在重新查。 */
  readonly refreshing?: boolean;
  /** 放在别的浮层里时去掉自己的底色和边框,免得叠成两层。 */
  readonly flat?: boolean;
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
    <article className={flat ? `${styles.card} ${styles.flat}` : styles.card}>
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
            <Tooltip
              side="bottom"
              disabled={badgeText.length <= 24}
              trigger={
                <span className={styles.badge} data-tone={badgeTone}>
                  {badgeText}
                </span>
              }
            >
              {badgeText}
            </Tooltip>
          )}
          <RefreshAgentButton name={displayName} refreshing={refreshing} onRefresh={onRefresh} />
        </div>
      </div>

      {quota.status === "ok" && quota.accountType === "apiKey" && (
        <p className={styles.note}>{t("usagePage.apiKeyHint")}</p>
      )}

      {quota.status === "unauthenticated" && (
        <p className={styles.note}>{quota.message ?? t("usagePage.unauthenticatedHint")}</p>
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
          <span className={styles.creditsLabel}>
            {quota.credits.kind === "money" ? t("usagePage.balance") : t("usagePage.credits")}
          </span>
          <span className={styles.creditsValue}>
            {quota.credits.unlimited
              ? t("usagePage.creditsUnlimited")
              : (quota.credits.balance ?? "—")}
          </span>
        </div>
      )}

      {quota.status === "ok" && quota.checkin !== undefined && (
        <CheckinRow agentId={quota.agentId} checkin={quota.checkin} onDone={onRefresh} />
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

/** 手动获取区里的一张卡片:先说明取数方式,点"获取"才开始查;查到了就换成正常的用量卡片(取数方式的说明留在下面)。 */
function HeavyCard({
  row,
  onFetch,
}: {
  readonly row: QuotaRow & { readonly method: QuotaMethod };
  readonly onFetch: () => void;
}) {
  const { t } = useTranslation();
  const agent = useAgents()?.agents.find((item) => item.id === row.agentId);
  const name = agent?.name ?? row.agentId;
  const how = (
    <p className={styles.method}>{t(`usagePage.heavy.method.${row.method}`, { name })}</p>
  );
  if (row.quota !== null)
    return (
      <>
        <QuotaCard quota={row.quota} refreshing={row.loading} onRefresh={onFetch} />
        {row.failure !== null && (
          <p className={styles.note} data-tone="danger">
            {row.failure}
          </p>
        )}
        {how}
      </>
    );
  return (
    <article className={styles.card}>
      <div className={styles.cardHead}>
        <div className={styles.agentIdentity}>
          <ProviderIcon agent={agent ?? { id: row.agentId, name, command: [] }} size="lg" />
          <div className={styles.agentMeta}>
            <span className={styles.agentName}>{name}</span>
          </div>
        </div>
        <Button size="sm" variant="outline" disabled={row.loading} onClick={onFetch}>
          {row.loading ? (
            <RefreshCw size={12} strokeWidth={1.75} className={styles.spinning} aria-hidden />
          ) : null}
          {row.loading ? t("usagePage.heavy.fetching") : t("usagePage.heavy.fetch")}
        </Button>
      </div>
      {how}
      {row.failure !== null ? (
        <p className={styles.note} data-tone="danger">
          {row.failure}
        </p>
      ) : (
        !row.loading && <p className={styles.note}>{t("usagePage.heavy.notFetched")}</p>
      )}
    </article>
  );
}

/** 弹窗里一个 agent 的状态:最近一次的结果(可能还没有)、是不是正在查、这次查失败的原因。 */
interface QuotaRow {
  readonly agentId: string;
  /** 重探测(慢、成本高)的 agent 才有:取数方式。它们不自动查,放在底部折叠的"手动获取"区。 */
  readonly method: QuotaMethod | null;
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
  // 手动获取区里的不算:它们只在用户点"获取"时才查,不该让顶部的"刷新"一直转
  const loading = rows?.some((row) => row.loading && row.method === null) ?? error === null;
  const [heavyOpen, setHeavyOpen] = useState(false);
  const [listRef, columns] = useColumnCount();
  const autoRows = rows?.filter((row) => row.method === null) ?? [];
  const heavyRows = (rows ?? []).filter(
    (row): row is QuotaRow & { readonly method: QuotaMethod } => row.method !== null,
  );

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
        const { agentIds, heavy } = await connection.request("getAgentQuotaTargets", {});
        if (seq !== requestSeq.current) return;
        const previous = new Map(rowsRef.current?.map((row) => [row.agentId, row]) ?? []);
        const initial = [
          ...agentIds.map((agentId): QuotaRow => ({
            agentId,
            method: null,
            quota: previous.get(agentId)?.quota ?? null,
            loading: true,
            failure: null,
          })),
          // 重探测不自动查:保留上次手动取到的结果和正在进行的状态
          ...heavy.map(({ agentId, method }): QuotaRow => ({
            agentId,
            method,
            quota: previous.get(agentId)?.quota ?? null,
            loading: previous.get(agentId)?.loading ?? false,
            failure: previous.get(agentId)?.failure ?? null,
          })),
        ];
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
              {autoRows.length > 0 && (
                <Masonry
                  columnsCount={Math.min(columns, autoRows.length)}
                  gutter="var(--space-3)"
                  style={{
                    maxWidth: `calc(${Math.min(columns, autoRows.length)} * ${MAX_CARD_WIDTH}px)`,
                  }}
                >
                  {autoRows.map((row) => (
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
              )}
              {heavyRows.length > 0 && (
                <section className={styles.heavy}>
                  <button
                    type="button"
                    className={`${styles.heavyToggle} no-drag`}
                    aria-expanded={heavyOpen}
                    data-heavy-toggle
                    onClick={() => setHeavyOpen((value) => !value)}
                  >
                    <ChevronRight
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden
                      className={heavyOpen ? styles.chevronOpen : undefined}
                    />
                    <span>{t("usagePage.heavy.title")}</span>
                    <span className={styles.heavyCount}>{heavyRows.length}</span>
                  </button>
                  {heavyOpen && (
                    <>
                      <p className={styles.note}>{t("usagePage.heavy.hint")}</p>
                      <Masonry
                        columnsCount={Math.min(columns, heavyRows.length)}
                        gutter="var(--space-3)"
                        style={{
                          maxWidth: `calc(${Math.min(columns, heavyRows.length)} * ${MAX_CARD_WIDTH}px)`,
                        }}
                      >
                        {heavyRows.map((row) => (
                          <div key={row.agentId} className={styles.cardWithNote}>
                            <HeavyCard row={row} onFetch={() => queryAgent(row.agentId, true)} />
                          </div>
                        ))}
                      </Masonry>
                    </>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
