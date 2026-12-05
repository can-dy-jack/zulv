import type { Diagnostics, ProbeResult } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { useAuthError, useConnectionStatus, useServerInfo } from "./hooks.ts";
import { connection } from "./runtime.ts";

const POLL_MS = 3000;

const statusText = {
  connecting: "连接中",
  open: "正常",
  "waiting-retry": "重连中",
  closed: "已断开",
} as const;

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

/** 只在 dev 模式下出现:连接、provider、进程与队列的实时状态,以及 provider 健康检查。 */
export function DevPanel() {
  const info = useServerInfo();
  const status = useConnectionStatus();
  const authError = useAuthError();
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [probe, setProbe] = useState<ProbeResult | "running" | null>(null);

  useEffect(() => {
    if (info?.mode !== "dev" || status !== "open") return;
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
  }, [info?.mode, status]);

  const runProbe = useCallback(() => {
    setProbe("running");
    connection.request("probeProvider").then(setProbe, (error: unknown) =>
      setProbe({
        ok: false,
        ms: 0,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }, []);

  if (info?.mode !== "dev") return null;
  const live = status === "open" ? diagnostics : null;

  return (
    <footer className="dev-panel">
      <span className="dev-label">DEV</span>
      <Chip
        ok={status === "open"}
        label={`WebSocket ${statusText[status]}`}
        detail={authError ?? undefined}
      />
      <Chip
        ok={probe === null || probe === "running" ? null : probe.ok}
        label={
          probe === "running"
            ? "provider 检测中…"
            : probe === null
              ? "provider 未检测"
              : probe.ok
                ? `provider 正常 ${probe.ms}ms`
                : "provider 异常"
        }
        detail={probe !== null && probe !== "running" ? (probe.error ?? undefined) : undefined}
      />
      <button type="button" onClick={runProbe} disabled={status !== "open" || probe === "running"}>
        检测 provider
      </button>
      {probe !== null && probe !== "running" && probe.error !== null && (
        <span className="dev-error">{probe.error}</span>
      )}
      {live !== null && (
        <>
          <span>{live.provider.description}</span>
          <span>审批:{live.capabilities.approvals ? "有" : "无"}</span>
          <span>会话 {live.sessions}</span>
          <span>运行中 {live.activeRuns}</span>
          <span>终端 {live.terminals}</span>
          <span>
            队列 {live.outbox.pending}/{live.outbox.running}
            {live.outbox.failed > 0 && <b className="dev-error"> 失败 {live.outbox.failed}</b>}
          </span>
          <span>客户端 {live.clients}</span>
          <span>pid {live.pid}</span>
          <span>运行 {uptime(live.startedAt)}</span>
        </>
      )}
    </footer>
  );
}
