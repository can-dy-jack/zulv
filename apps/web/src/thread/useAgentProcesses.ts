import type { AgentProcess } from "@zulv/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";

const POLL_MS = 5_000;

/**
 * 对话详情卡片的定时刷新:线程 agent 启动的进程(`listAgentProcesses`),同一节拍调 `onTick`(刷新终端在跑什么)。
 * 只在 `enabled`、连接正常、页面可见时每 5 秒一次;挂载、`refreshKey` 变化(每结束一轮)、回到前台时立即刷新。
 * 失败保留上一次;`null` 是服务端查不到进程树(Windows),换线程先清空。
 */
export function useAgentProcesses({
  threadId,
  enabled,
  refreshKey,
  onTick,
}: {
  readonly threadId: string;
  readonly enabled: boolean;
  readonly refreshKey: unknown;
  readonly onTick?: () => void;
}): {
  readonly processes: ReadonlyArray<AgentProcess> | null;
  readonly stop: (pid: number) => Promise<void>;
} {
  const connectionStatus = useConnectionStatus();
  const active = enabled && connectionStatus === "open";
  const [processes, setProcesses] = useState<ReadonlyArray<AgentProcess> | null>(null);
  const sequence = useRef(0);
  const tick = useRef(onTick);
  tick.current = onTick;

  useEffect(() => {
    sequence.current += 1;
    setProcesses(null);
  }, [threadId]);

  const refresh = useCallback(() => {
    const mine = ++sequence.current;
    tick.current?.();
    connection.request("listAgentProcesses", { threadId }).then(
      (next) => {
        if (sequence.current === mine) setProcesses(next);
      },
      () => {},
    );
  }, [threadId]);

  useEffect(() => {
    if (active) refresh();
    // refreshKey 只用来触发重新请求
  }, [active, refresh, refreshKey]);

  useEffect(() => {
    if (!active) return;
    const onWake = () => document.visibilityState === "visible" && refresh();
    const timer = setInterval(onWake, POLL_MS);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [active, refresh]);

  const stop = useCallback(
    async (pid: number) => {
      try {
        await connection.request("stopAgentProcess", { threadId, pid });
      } finally {
        refresh();
      }
    },
    [threadId, refresh],
  );

  return { processes: enabled ? processes : null, stop };
}
