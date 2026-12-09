import type {
  Diagnostics,
  DiagnosticsAgentProblem,
  DiagnosticsOutboxEffect,
} from "@zulv/contracts";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { durationSince, pendingIsDue, shellSyncState, type ShellSyncState } from "./devPanel.ts";
import { useAuthError, useConnectionStatus, useServerInfo } from "../state/hooks.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { connection, shell } from "../state/runtime.ts";
import { Popover } from "../ui/Popover.tsx";

const POLL_MS = 3000;

const subscribeShell = (listener: () => void) => shell.store.subscribe(listener);
const getShellSync = (): ShellSyncState => {
  const state = shell.store.getState();
  return shellSyncState(state.synced, state.error);
};

function Chip({
  ok,
  label,
  detail,
}: {
  readonly ok: boolean | null;
  readonly label: string;
  readonly detail?: string | undefined;
}) {
  return (
    <span className={`chip ${ok === null ? "" : ok ? "chip-ok" : "chip-bad"}`} title={detail}>
      {label}
    </span>
  );
}

function DetailRow({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly detail?: string | undefined;
}) {
  return (
    <div className="dev-detail-row" title={detail}>
      <span>{label}</span>
      <span className="dev-detail-value">{value}</span>
    </div>
  );
}

function EffectDetails({
  effect,
  ageAt,
  showSchedule,
}: {
  readonly effect: DiagnosticsOutboxEffect | null;
  readonly ageAt: "createdAt" | "updatedAt";
  readonly showSchedule: boolean;
}) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  if (effect === null) return <div className="dev-none">{t("dev.none")}</div>;
  const schedule = pendingIsDue(effect)
    ? t("dev.effectDue")
    : t("dev.effectRetryAt", { time: formatDateTime(effect.availableAt) });
  return (
    <div className="dev-effect">
      <div className="dev-effect-title">
        <code>{effect.type}</code>
        <span>{t("dev.effectAge", { value: durationSince(effect[ageAt]) })}</span>
      </div>
      <div className="dev-effect-meta">
        {t("dev.effectThread")} <code>{effect.threadId}</code>
      </div>
      <div className="dev-effect-meta">
        {t("dev.effectAttempts", { count: effect.attemptCount })}
        {showSchedule ? ` · ${schedule}` : ""}
      </div>
      {effect.lastError !== null && <div className="dev-effect-error">{effect.lastError}</div>}
    </div>
  );
}

function ProviderProblemDetails({
  problems,
}: {
  readonly problems: ReadonlyArray<DiagnosticsAgentProblem>;
}) {
  const { t } = useTranslation();
  if (problems.length === 0) return <div className="dev-none">{t("dev.providersHealthy")}</div>;
  return (
    <div className="dev-provider-list">
      {problems.map((agent) => (
        <div className="dev-provider" key={agent.id}>
          <div className="dev-effect-title">
            <span>{agent.name}</span>
            <span>{t(`dev.providerStatus.${agent.status}`)}</span>
          </div>
          <div className="dev-effect-meta">
            {agent.auth === "authenticated"
              ? t("agents.authYes")
              : agent.auth === "unauthenticated"
                ? t("agents.authNo")
                : t("agents.authUnknown")}
          </div>
          {agent.message !== null && <div className="dev-effect-error">{agent.message}</div>}
        </div>
      ))}
    </div>
  );
}

function DevDetails({
  diagnostics,
  latencyMs,
  sync,
  connectionState,
  authError,
}: {
  readonly diagnostics: Diagnostics;
  readonly latencyMs: number | null;
  readonly sync: ShellSyncState;
  readonly connectionState: string;
  readonly authError: string | null;
}) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const { runs, outbox } = diagnostics;
  return (
    <div className="dev-details">
      <div className="dev-details-title">{t("dev.detailsTitle")}</div>
      <section className="dev-section">
        <h3>{t("dev.sections.connection")}</h3>
        <DetailRow
          label={t("dev.labels.websocket")}
          value={connectionState}
          detail={authError ?? undefined}
        />
        <DetailRow label={t("dev.labels.sync")} value={t(`dev.sync.${sync}`)} />
        <DetailRow
          label={t("dev.labels.latency")}
          value={latencyMs === null ? t("dev.none") : `${latencyMs}ms`}
        />
        <DetailRow label={t("dev.labels.clients")} value={diagnostics.clients} />
      </section>

      <section className="dev-section">
        <h3>{t("dev.sections.execution")}</h3>
        <DetailRow label={t("status.run.starting")} value={runs.starting} />
        <DetailRow label={t("status.run.running")} value={runs.running} />
        <DetailRow label={t("status.run.waiting")} value={runs.waiting} />
        <DetailRow
          label={t("dev.labels.longestRun")}
          value={
            runs.longestStartedAt === null ? t("dev.none") : durationSince(runs.longestStartedAt)
          }
        />
      </section>

      <section className="dev-section">
        <h3>{t("dev.sections.queue")}</h3>
        <DetailRow label={t("dev.labels.pending")} value={outbox.pending} />
        <DetailRow label={t("dev.labels.runningEffects")} value={outbox.running} />
        <DetailRow label={t("dev.labels.failedEffects")} value={outbox.failed} />
        <h4>{t("dev.labels.oldestPending")}</h4>
        <EffectDetails effect={outbox.oldestPending} ageAt="createdAt" showSchedule />
        <h4>{t("dev.labels.latestFailure")}</h4>
        <EffectDetails effect={outbox.latestFailure} ageAt="updatedAt" showSchedule={false} />
      </section>

      <section className="dev-section">
        <h3>{t("dev.sections.providers")}</h3>
        <ProviderProblemDetails problems={diagnostics.agentProblems} />
      </section>

      <section className="dev-section">
        <h3>{t("dev.sections.processes")}</h3>
        <DetailRow label={t("dev.labels.providerSessions")} value={diagnostics.sessions} />
        <DetailRow label={t("dev.labels.terminals")} value={diagnostics.terminals} />
        <DetailRow label={t("dev.labels.pid")} value={diagnostics.pid} />
        <DetailRow label={t("dev.labels.node")} value={diagnostics.node} />
        <DetailRow label={t("dev.labels.started")} value={formatDateTime(diagnostics.startedAt)} />
      </section>
    </div>
  );
}

/** 只在服务端开放诊断时出现(dev 模式,或 ZULV_DIAGNOSTICS=1):连接/同步、执行队列和 provider 异常的实时状态。 */
export function DevPanel() {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const info = useServerInfo();
  const status = useConnectionStatus();
  const authError = useAuthError();
  const sync = useSyncExternalStore(subscribeShell, getShellSync);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  useEffect(() => {
    if (info?.diagnostics !== true || status !== "open") return;
    let cancelled = false;
    const poll = () => {
      const started = Date.now();
      connection.request("getDiagnostics").then(
        (value) => {
          if (cancelled) return;
          setDiagnostics(value);
          setLatencyMs(Math.max(0, Date.now() - started));
        },
        () => {},
      );
    };
    poll();
    const timer = setInterval(() => poll(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [info?.diagnostics, status]);

  if (info?.diagnostics !== true) return null;
  const live = status === "open" ? diagnostics : null;
  const connectionState = t(`status.connection.${status}`);
  const activeRunning = live === null ? 0 : live.runs.starting + live.runs.running;
  const oldestPending = live?.outbox.oldestPending ?? null;
  const oldestPendingDue = oldestPending !== null && pendingIsDue(oldestPending);
  const queueDetail =
    live === null
      ? undefined
      : [
          oldestPending === null
            ? null
            : `${oldestPending.type} · ${t("dev.effectAge", {
                value: durationSince(oldestPending.createdAt),
              })} · ${
                pendingIsDue(oldestPending)
                  ? t("dev.effectDue")
                  : t("dev.effectRetryAt", { time: formatDateTime(oldestPending.availableAt) })
              }${oldestPending.lastError === null ? "" : ` · ${oldestPending.lastError}`}`,
          live.outbox.latestFailure === null
            ? null
            : `${live.outbox.latestFailure.type} · ${t("dev.effectAge", {
                value: durationSince(live.outbox.latestFailure.updatedAt),
              })} · ${live.outbox.latestFailure.lastError ?? t("dev.noErrorMessage")}`,
        ]
          .filter((part) => part !== null)
          .join("\n");
  const providerDetail =
    live === null || live.agentProblems.length === 0
      ? undefined
      : live.agentProblems
          .map((agent) => `${agent.name}: ${agent.status} · ${agent.message ?? agent.auth}`)
          .join("\n");

  return (
    <footer className="dev-panel">
      <Popover
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        side="top"
        align="start"
        className="dev-popover"
        trigger={
          <button
            type="button"
            className="dev-label"
            aria-label={t("dev.toggleDetails")}
            title={t("dev.toggleDetails")}
          >
            DEV
          </button>
        }
      >
        {live === null ? (
          <div className="dev-none dev-popover-empty">
            {status === "open" ? t("dev.loading") : t("dev.disconnected")}
          </div>
        ) : (
          <DevDetails
            diagnostics={live}
            latencyMs={latencyMs}
            sync={sync}
            connectionState={connectionState}
            authError={authError}
          />
        )}
      </Popover>
      <Chip
        ok={status === "open"}
        label={
          status === "open" && latencyMs !== null
            ? t("dev.wsLatency", { ms: latencyMs })
            : t("dev.websocket", { state: connectionState })
        }
        detail={authError ?? connectionState}
      />
      {status === "open" && (
        <Chip
          ok={sync === "live" ? true : sync === "failed" ? false : null}
          label={t(`dev.sync.${sync}`)}
        />
      )}
      {live !== null && (
        <>
          <span title={formatDateTime(live.startedAt)}>
            {t("dev.uptime", { value: durationSince(live.startedAt) })}
          </span>
          <span
            title={t("dev.runsDetail", {
              starting: live.runs.starting,
              running: live.runs.running,
              waiting: live.runs.waiting,
            })}
          >
            {t("dev.runs", { running: activeRunning, waiting: live.runs.waiting })}
          </span>
          <span title={queueDetail}>
            {t("dev.queue", { pending: live.outbox.pending, running: live.outbox.running })}
            {oldestPendingDue && (
              <b className="dev-warning">
                {" "}
                {t("dev.queueOldest", { value: durationSince(oldestPending.createdAt) })}
              </b>
            )}
            {live.outbox.failed > 0 && (
              <b className="dev-error"> {t("dev.failed", { count: live.outbox.failed })}</b>
            )}
          </span>
          {live.agentProblems.length > 0 && (
            <Chip
              ok={false}
              label={t("dev.providerIssues", { count: live.agentProblems.length })}
              detail={providerDetail}
            />
          )}
        </>
      )}
    </footer>
  );
}
