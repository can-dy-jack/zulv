import type { AgentQuotaSnapshot, QuotaCredits } from "@zulv/contracts";
import {
  formatTrayHeightTitle,
  TRAY_REFRESH_EVENT,
  trayActionUrl,
  type TrayAction,
} from "@zulv/shared/tray";
import { Check, RefreshCw, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { refreshAgents, useAgents } from "../agents/agents.ts";
import { LOCALE_KEY } from "../i18n/controller.ts";
import { DATE_TIME_KEY } from "../i18n/dateTimeController.ts";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { useAuthError, useConnectionStatus, useScopes } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { CUSTOM_THEMES_KEY, PREFERENCE_KEY } from "../theme/controller.ts";
import { quotaWindows } from "./quotaSummary.ts";
import {
  formatTrayPlan,
  formatTrayWindowDetail,
  formatTrayWindowLabel,
  trayWindowRemaining,
  trayWindowTone,
  type TrayWindowFallbackLabels,
} from "./trayFormat.ts";
import {
  readPinnedTrayAgents,
  resolveVisibleTrayAgents,
  toggleTrayAgent,
  TRAY_AGENTS_STORAGE_KEY,
  writePinnedTrayAgents,
} from "./trayPrefs.ts";
import styles from "./TrayQuotaApp.module.css";

/** 浮层打开时，距上次查回不足 60 秒直接复用（与服务端缓存 TTL 对齐），不重复打供应商 API。 */
const AUTO_REFRESH_MAX_AGE_MS = 60_000;
const OPEN_EVENT_COALESCE_MS = 400;
const COUNTDOWN_TICK_MS = 30_000;

const RELOAD_STORAGE_KEYS: ReadonlySet<string> = new Set([
  PREFERENCE_KEY,
  CUSTOM_THEMES_KEY,
  LOCALE_KEY,
  DATE_TIME_KEY,
]);

function triggerTrayAction(action: TrayAction): void {
  window.open(trayActionUrl(action), "_blank");
}

interface TrayRowState {
  readonly quota: AgentQuotaSnapshot | null;
  readonly loading: boolean;
  readonly failure: string | null;
  readonly fetchedAt: number;
}

const EMPTY_ROW: TrayRowState = { quota: null, loading: false, failure: null, fetchedAt: 0 };

function isMoneyCredits(credits: QuotaCredits): boolean {
  if (credits.kind === "money") return true;
  const text = credits.balance?.trim() ?? "";
  return /^[¥$€£]/.test(text);
}

function hasEmbeddedUnit(balance: string): boolean {
  return /[a-zA-Z\u4e00-\u9fff]/.test(balance);
}

function AgentSection({
  agentId,
  state,
  canWrite,
  nowMs,
  fallbacks,
  onRefresh,
}: {
  readonly agentId: string;
  readonly state: TrayRowState;
  readonly canWrite: boolean;
  readonly nowMs: number;
  readonly fallbacks: TrayWindowFallbackLabels;
  readonly onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const agentList = useAgents();
  const agent = agentList?.agents.find((item) => item.id === agentId);
  const displayName = agent?.name ?? agentId;
  const iconAgent = agent ?? {
    id: agentId,
    name: displayName,
    command: [state.quota?.provider ?? agentId],
  };

  const [claiming, setClaiming] = useState(false);

  const quota = state.quota;
  const windows = quotaWindows(quota);
  const plan = formatTrayPlan(quota?.planType, displayName);
  const credits = quota?.status === "ok" && quota.credits?.hasCredits ? quota.credits : null;
  const pendingCheckin =
    quota?.status === "ok" &&
    quota.checkin !== undefined &&
    !quota.checkin.checkedInToday &&
    canWrite;

  const claimCheckin = () => {
    setClaiming(true);
    connection.request("claimAgentCheckin", { agentId }).then(
      () => {
        setClaiming(false);
        onRefresh();
      },
      () => {
        setClaiming(false);
      },
    );
  };

  // 右侧行内摘要：仅在没有窗口（如 DeepSeek 余额、未登录、错误、首次加载）或有附加余额/签到时展示
  const renderRightContent = () => {
    if (pendingCheckin) {
      return (
        <button
          type="button"
          className={styles.checkinLink}
          disabled={claiming}
          onClick={claimCheckin}
        >
          {claiming ? t("usagePage.checkin.claiming") : t("usagePage.checkin.claim")}
        </button>
      );
    }

    if (windows.length > 0) {
      // 有窗口时，标题行右侧尽量留白；仅当额外存在金额余额时小字附在右侧
      if (credits !== null && !credits.unlimited && credits.balance !== null) {
        return <span className={styles.inlineSubValue}>{credits.balance}</span>;
      }
      return null;
    }

    if (credits !== null) {
      if (credits.unlimited) {
        return <span className={styles.inlineValue}>{t("usagePage.creditsUnlimited")}</span>;
      }
      const balance = credits.balance ?? "—";
      const showPrefix = isMoneyCredits(credits) || !hasEmbeddedUnit(balance);
      return (
        <span className={styles.inlineRight}>
          {showPrefix && (
            <span className={styles.inlineLabel}>
              {isMoneyCredits(credits) ? t("usagePage.balance") : fallbacks.quota}
            </span>
          )}
          <span className={styles.inlineValue}>{balance}</span>
        </span>
      );
    }

    if (state.failure !== null || quota?.status === "error") {
      return (
        <span className={styles.inlineStatus} data-tone="danger">
          {t("usagePage.errorStatus")}
        </span>
      );
    }
    if (quota?.status === "unauthenticated") {
      return (
        <span className={styles.inlineStatus} data-tone="warning">
          {t("usagePage.unauthenticated")}
        </span>
      );
    }
    if (quota?.status === "unsupported") {
      return <span className={styles.inlineStatus}>{t("usagePage.unsupported")}</span>;
    }
    if (quota?.status === "ok" && quota.accountType === "apiKey") {
      return <span className={styles.inlineStatus}>API Key</span>;
    }
    if (state.loading) {
      return (
        <RefreshCw
          size={12}
          strokeWidth={1.75}
          className={`${styles.spinning} ${styles.mutedSpin}`}
          aria-hidden
        />
      );
    }
    return null;
  };

  return (
    <section className={styles.section}>
      <div className={styles.agentLine}>
        <div className={styles.identity}>
          <span className={styles.iconWrap}>
            <ProviderIcon agent={iconAgent} size="xs" />
          </span>
          <span className={styles.agentName}>{displayName}</span>
          {plan !== null && <span className={styles.planName}>{plan}</span>}
        </div>
        {renderRightContent()}
      </div>

      {windows.length > 0 && (
        <div className={styles.windowsCard}>
          {windows.map((win, index) => {
            const label = formatTrayWindowLabel(win, fallbacks);
            const detail = formatTrayWindowDetail(win, nowMs);
            const remaining = trayWindowRemaining(win);
            const tone = trayWindowTone(win);
            return (
              <div
                key={`${win.id ?? win.windowDurationMins ?? index}-${index}`}
                className={styles.windowRow}
              >
                <span className={styles.winLabel}>{label}</span>
                {detail !== "" && <span className={styles.winDetail}>{detail}</span>}
                <div
                  className={styles.barTrack}
                  role="progressbar"
                  aria-label={label}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={remaining}
                >
                  <div
                    className={styles.barFill}
                    data-tone={tone}
                    style={{ width: `${remaining}%` }}
                  />
                </div>
                <span className={styles.winPercent} data-tone={tone}>
                  {remaining}%
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * 菜单栏图标点开后的极简余额浮层（路由 `/tray`）。
 * 无顶栏、无多余边框：直接列出常用轻量 Agent 的窗口剩余比例或账户余额，高度随内容自适应。
 */
export function TrayQuotaApp() {
  const { t } = useTranslation();
  const status = useConnectionStatus();
  const authError = useAuthError();
  const canWrite = useScopes().has("write");
  const agentList = useAgents();

  const [availableIds, setAvailableIds] = useState<readonly string[] | null>(null);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [pinnedIds, setPinnedIds] = useState<readonly string[] | null>(() =>
    readPinnedTrayAgents(),
  );
  const [managing, setManaging] = useState(false);
  const [rows, setRows] = useState<ReadonlyMap<string, TrayRowState>>(() => new Map());
  const [nowMs, setNowMs] = useState(() => Date.now());

  const rootRef = useRef<HTMLDivElement | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const pinnedRef = useRef(pinnedIds);
  pinnedRef.current = pinnedIds;
  const agentSeq = useRef(new Map<string, number>());
  const targetSeq = useRef(0);
  const lastOpenRefreshAt = useRef(0);

  const fallbacks = useMemo<TrayWindowFallbackLabels>(
    () => ({
      plan: t("trayQuota.window.plan"),
      addon: t("trayQuota.window.addon"),
      budget: t("trayQuota.window.budget"),
      onDemand: t("trayQuota.window.onDemand"),
      quota: t("trayQuota.window.quota"),
    }),
    [t],
  );

  const visibleIds = useMemo(
    () => (availableIds === null ? [] : resolveVisibleTrayAgents(availableIds, pinnedIds)),
    [availableIds, pinnedIds],
  );

  // 浮层外层页面禁止滚动，通过 ResizeObserver 把真实内容高度经 document.title 上报给桌面壳自适应窗口高度
  useEffect(() => {
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    document.body.style.background = "var(--bg-panel)";
    const el = rootRef.current;
    if (el === null) return;
    let lastReported = 0;
    const report = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height > 0 && height !== lastReported) {
        lastReported = height;
        document.title = formatTrayHeightTitle(height);
      }
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 倒计时每 30 秒刷新一次
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") setNowMs(Date.now());
    }, COUNTDOWN_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const patchRow = useCallback((agentId: string, patch: Partial<TrayRowState>) => {
    setRows((current) => {
      const next = new Map(current);
      next.set(agentId, { ...(current.get(agentId) ?? EMPTY_ROW), ...patch });
      rowsRef.current = next;
      return next;
    });
  }, []);

  const queryAgent = useCallback(
    (agentId: string, refresh: boolean) => {
      const seq = (agentSeq.current.get(agentId) ?? 0) + 1;
      agentSeq.current.set(agentId, seq);
      patchRow(agentId, { loading: true, failure: null });
      connection.request("getAgentQuotas", { agentId, refresh }).then(
        (result) => {
          if (agentSeq.current.get(agentId) !== seq) return;
          patchRow(agentId, {
            quota: result.quotas[0] ?? null,
            loading: false,
            failure: null,
            fetchedAt: Date.now(),
          });
        },
        (reason: unknown) => {
          if (agentSeq.current.get(agentId) !== seq) return;
          patchRow(agentId, {
            loading: false,
            failure: reason instanceof Error ? reason.message : t("usagePage.loadError"),
            fetchedAt: Date.now(),
          });
        },
      );
    },
    [patchRow, t],
  );

  const syncTargetsAndQuotas = useCallback(
    async (forceRefresh: boolean) => {
      if (connection.getStatus() !== "open") return;
      const seq = ++targetSeq.current;
      setTargetsError(null);
      setNowMs(Date.now());
      try {
        const [{ agentIds }] = await Promise.all([
          connection.request("getAgentQuotaTargets", {}),
          refreshAgents(),
        ]);
        if (seq !== targetSeq.current) return;
        setAvailableIds(agentIds);
        const visible = resolveVisibleTrayAgents(agentIds, pinnedRef.current);
        const now = Date.now();
        for (const agentId of visible) {
          const entry = rowsRef.current.get(agentId);
          const stale =
            forceRefresh ||
            entry === undefined ||
            entry.fetchedAt === 0 ||
            now - entry.fetchedAt >= AUTO_REFRESH_MAX_AGE_MS;
          if (stale && entry?.loading !== true) queryAgent(agentId, forceRefresh);
        }
      } catch (error) {
        if (seq !== targetSeq.current) return;
        setTargetsError(error instanceof Error ? error.message : t("usagePage.loadError"));
      }
    },
    [queryAgent, t],
  );

  useEffect(() => {
    if (status === "open") void syncTargetsAndQuotas(false);
  }, [status, syncTargetsAndQuotas]);

  useEffect(() => {
    const onOpen = () => {
      const now = Date.now();
      if (now - lastOpenRefreshAt.current < OPEN_EVENT_COALESCE_MS) return;
      lastOpenRefreshAt.current = now;
      void syncTargetsAndQuotas(false);
    };
    window.addEventListener(TRAY_REFRESH_EVENT, onOpen);
    window.addEventListener("focus", onOpen);
    return () => {
      window.removeEventListener(TRAY_REFRESH_EVENT, onOpen);
      window.removeEventListener("focus", onOpen);
    };
  }, [syncTargetsAndQuotas]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null) return;
      if (event.key === TRAY_AGENTS_STORAGE_KEY) {
        setPinnedIds(readPinnedTrayAgents());
        return;
      }
      if (RELOAD_STORAGE_KEYS.has(event.key)) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (managing) setManaging(false);
      else triggerTrayAction("close");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [managing]);

  const handleToggleAgent = (agentId: string) => {
    if (availableIds === null) return;
    const next = toggleTrayAgent(availableIds, pinnedIds, agentId);
    writePinnedTrayAgents(next);
    setPinnedIds(next);
    if (next.includes(agentId)) {
      const entry = rowsRef.current.get(agentId);
      if (entry === undefined || entry.fetchedAt === 0) queryAgent(agentId, false);
    }
  };

  const handleResetDefault = () => {
    writePinnedTrayAgents(null);
    setPinnedIds(null);
    if (availableIds !== null) {
      for (const id of resolveVisibleTrayAgents(availableIds, null)) {
        const entry = rowsRef.current.get(id);
        if (entry === undefined || entry.fetchedAt === 0) queryAgent(id, false);
      }
    }
  };

  const anyLoading = visibleIds.some((id) => rows.get(id)?.loading === true);
  const totalAvailable = availableIds?.length ?? 0;

  return (
    <div ref={rootRef} className={styles.root}>
      {managing && availableIds !== null && totalAvailable > 0 ? (
        <main className={styles.manageBody}>
          {availableIds.map((agentId) => {
            const agent = agentList?.agents.find((item) => item.id === agentId);
            const name = agent?.name ?? agentId;
            const checked = visibleIds.includes(agentId);
            return (
              <button
                key={agentId}
                type="button"
                className={styles.manageItem}
                data-checked={checked || undefined}
                aria-pressed={checked}
                onClick={() => handleToggleAgent(agentId)}
              >
                <span className={styles.manageIdentity}>
                  <ProviderIcon agent={agent ?? { id: agentId, name, command: [] }} size="xs" />
                  <span className={styles.agentName}>{name}</span>
                </span>
                <span className={styles.checkMark} aria-hidden>
                  {checked && <Check size={14} strokeWidth={2.2} />}
                </span>
              </button>
            );
          })}
        </main>
      ) : (
        <main className={styles.body}>
          {status !== "open" ? (
            <div className={styles.emptyState}>
              <p className={styles.emptyText}>
                {authError !== null ? t("app.noAccess") : t("app.connecting")}
              </p>
            </div>
          ) : targetsError !== null && availableIds === null ? (
            <div className={styles.emptyState}>
              <p className={styles.emptyText}>{targetsError}</p>
            </div>
          ) : availableIds === null ? (
            <div className={styles.emptyState}>
              <RefreshCw
                size={15}
                strokeWidth={1.75}
                className={`${styles.spinning} ${styles.mutedSpin}`}
                aria-hidden
              />
            </div>
          ) : totalAvailable === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.emptyText}>{t("usagePage.empty")}</p>
              <button
                type="button"
                className={styles.footerTextBtn}
                onClick={() => triggerTrayAction("open-settings")}
              >
                {t("trayQuota.openSettings")}
              </button>
            </div>
          ) : visibleIds.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.emptyText}>{t("trayQuota.noneSelected")}</p>
              <button
                type="button"
                className={styles.footerTextBtn}
                onClick={() => setManaging(true)}
              >
                {t("trayQuota.chooseAgents")}
              </button>
            </div>
          ) : (
            visibleIds.map((agentId) => (
              <AgentSection
                key={agentId}
                agentId={agentId}
                state={rows.get(agentId) ?? EMPTY_ROW}
                canWrite={canWrite}
                nowMs={nowMs}
                fallbacks={fallbacks}
                onRefresh={() => queryAgent(agentId, true)}
              />
            ))
          )}
        </main>
      )}

      <footer className={styles.footer}>
        {managing ? (
          <>
            <button
              type="button"
              className={styles.footerTextBtn}
              onClick={() => triggerTrayAction("open-usage")}
            >
              {t("trayQuota.viewAll")}
            </button>
            <div className={styles.footerIcons}>
              {pinnedIds !== null && (
                <button
                  type="button"
                  className={styles.footerMutedBtn}
                  onClick={handleResetDefault}
                >
                  {t("trayQuota.resetDefault")}
                </button>
              )}
              <button
                type="button"
                className={styles.footerTextBtn}
                onClick={() => setManaging(false)}
              >
                {t("trayQuota.done")}
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              className={styles.footerTextBtn}
              onClick={() => triggerTrayAction("open-app")}
            >
              {t("trayQuota.openApp")}
            </button>
            <div className={styles.footerIcons}>
              <button
                type="button"
                className={styles.iconBtn}
                disabled={anyLoading || status !== "open"}
                aria-label={t("usagePage.refresh")}
                title={t("usagePage.refresh")}
                onClick={() => void syncTargetsAndQuotas(true)}
              >
                <RefreshCw
                  size={14}
                  strokeWidth={1.75}
                  className={anyLoading ? styles.spinning : undefined}
                  aria-hidden
                />
              </button>
              {totalAvailable > 0 && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  aria-label={t("trayQuota.manage")}
                  title={t("trayQuota.manage")}
                  onClick={() => setManaging(true)}
                >
                  <Settings size={14} strokeWidth={1.75} aria-hidden />
                </button>
              )}
            </div>
          </>
        )}
      </footer>
    </div>
  );
}
