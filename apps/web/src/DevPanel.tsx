import type { Diagnostics, ProbeResult } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { useAuthError, useConnectionStatus, useServerInfo } from "./hooks.ts";
import { useTranslation } from "./i18n/index.ts";
import { errorText } from "./i18n/messages.ts";
import { connection } from "./runtime.ts";
import { Button } from "./ui/Button.tsx";

const POLL_MS = 3000;

function uptime(startedAt: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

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

/** 只在服务端开放诊断时出现(dev 模式,或 ZULV_DIAGNOSTICS=1):连接、provider、进程与队列的实时状态,以及 provider 健康检查。 */
export function DevPanel() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const status = useConnectionStatus();
  const authError = useAuthError();
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [probe, setProbe] = useState<ProbeResult | "running" | null>(null);

  useEffect(() => {
    if (info?.diagnostics !== true || status !== "open") return;
    let cancelled = false;
    const poll = () =>
      connection.request("getDiagnostics").then(
        (value) => !cancelled && setDiagnostics(value),
        () => {},
      );
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [info?.diagnostics, status]);

  const runProbe = useCallback(() => {
    setProbe("running");
    connection.request("probeProvider").then(setProbe, (error: unknown) =>
      setProbe({
        ok: false,
        ms: 0,
        error: errorText(error),
      }),
    );
  }, []);

  if (info?.diagnostics !== true) return null;
  const live = status === "open" ? diagnostics : null;

  return (
    <footer className="dev-panel">
      <span className="dev-label">DEV</span>
      <Chip
        ok={status === "open"}
        label={t("dev.websocket", { state: t(`status.connection.${status}`) })}
        detail={authError ?? undefined}
      />
      <Chip
        ok={probe === null || probe === "running" ? null : probe.ok}
        label={
          probe === "running"
            ? t("dev.probing")
            : probe === null
              ? t("dev.notProbed")
              : probe.ok
                ? t("dev.probeOk", { ms: probe.ms })
                : t("dev.probeBad")
        }
        detail={probe !== null && probe !== "running" ? (probe.error ?? undefined) : undefined}
      />
      <Button size="xs" onClick={runProbe} disabled={status !== "open" || probe === "running"}>
        {t("dev.probe")}
      </Button>
      {probe !== null && probe !== "running" && probe.error !== null && (
        <span className="dev-error">{probe.error}</span>
      )}
      {live !== null && (
        <>
          <span>{live.provider.description}</span>
          <span>
            {t("dev.approvals", {
              value: live.capabilities.approvals ? t("dev.yes") : t("dev.no"),
            })}
          </span>
          <span>{t("dev.sessions", { count: live.sessions })}</span>
          <span>{t("dev.activeRuns", { count: live.activeRuns })}</span>
          <span>{t("dev.terminals", { count: live.terminals })}</span>
          <span>
            {t("dev.queue", { pending: live.outbox.pending, running: live.outbox.running })}
            {live.outbox.failed > 0 && (
              <b className="dev-error"> {t("dev.failed", { count: live.outbox.failed })}</b>
            )}
          </span>
          <span>{t("dev.clients", { count: live.clients })}</span>
          <span>pid {live.pid}</span>
          <span>{t("dev.uptime", { value: uptime(live.startedAt) })}</span>
        </>
      )}
    </footer>
  );
}
