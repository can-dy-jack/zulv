import type { ContextBreakdown, ThreadStats } from "@zulv/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";

/** 回合结束、用量更新常常一下来好几次:等这么久再拉。 */
const REFRESH_DELAY_MS = 1500;

export interface ThreadStatsState {
  readonly stats: ThreadStats | null;
  /** 让 agent 报一次上下文构成(服务端节流、不支持就给缓存)。 */
  readonly inspect: () => void;
  readonly inspecting: boolean;
}

/**
 * 对话详情"上下文与用量"的数据(RPC `getThreadStats`):挂载、换线程、连接恢复时立刻拉;`refreshKey` 变了
 * (回合结束、上下文用量更新)等一会儿再拉。失败保留上一次的,换线程先清空。
 */
export function useThreadStats({
  threadId,
  enabled,
  refreshKey,
}: {
  readonly threadId: string;
  readonly enabled: boolean;
  readonly refreshKey: unknown;
}): ThreadStatsState {
  const connectionStatus = useConnectionStatus();
  const active = enabled && connectionStatus === "open";
  const [stats, setStats] = useState<ThreadStats | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const sequence = useRef(0);
  const first = useRef(true);
  const current = useRef(threadId);
  current.current = threadId;

  useEffect(() => {
    sequence.current += 1;
    first.current = true;
    setStats(null);
  }, [threadId]);

  const refresh = useCallback(() => {
    const mine = ++sequence.current;
    connection.request("getThreadStats", { threadId }).then(
      (next) => {
        if (sequence.current === mine) setStats(next);
      },
      () => {},
    );
  }, [threadId]);

  useEffect(() => {
    if (!active) return;
    if (first.current) {
      first.current = false;
      refresh();
      return;
    }
    const timer = setTimeout(refresh, REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
    // refreshKey 只用来触发重新请求
  }, [active, refresh, refreshKey]);

  useEffect(() => {
    if (!active) first.current = true;
  }, [active]);

  const inspect = useCallback(() => {
    setInspecting(true);
    connection
      .request("inspectThreadContext", { threadId })
      .then(
        (data: ContextBreakdown | null) => {
          if (current.current !== threadId) return;
          setStats((previous) =>
            previous === null
              ? previous
              : {
                  ...previous,
                  breakdown: {
                    ...previous.breakdown,
                    data: data ?? previous.breakdown.data,
                    stale: false,
                  },
                },
          );
        },
        () => {},
      )
      .finally(() => setInspecting(false));
  }, [threadId]);

  return { stats: enabled ? stats : null, inspect, inspecting };
}
