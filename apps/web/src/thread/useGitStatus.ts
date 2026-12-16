import type { GitStatus } from "@zulv/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";

const POLL_MS = 30_000;

/**
 * 线程工作目录的 Git 状态(顶栏分支徽标用)。`enabled` 为 false(不是 Git 项目)时不请求。
 * 刷新时机:挂载、连接恢复、`refreshKey` 变化(每结束一轮)、页面回到前台、页面可见时每 30 秒。
 * 请求失败保留上一次的状态;换线程先清空,旧线程晚到的结果丢掉。
 */
export function useGitStatus(
  threadId: string,
  enabled: boolean,
  refreshKey: unknown,
): { readonly status: GitStatus | null; readonly refresh: () => void } {
  const connectionStatus = useConnectionStatus();
  const [status, setStatus] = useState<GitStatus | null>(null);
  const sequence = useRef(0);
  const active = enabled && connectionStatus === "open";

  useEffect(() => {
    sequence.current += 1;
    setStatus(null);
  }, [threadId]);

  const refresh = useCallback(() => {
    const mine = ++sequence.current;
    connection.request("getGitStatus", { threadId }).then(
      (next) => {
        if (sequence.current === mine) setStatus(next);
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
    const visible = () => document.visibilityState === "visible";
    const onWake = () => visible() && refresh();
    const timer = setInterval(onWake, POLL_MS);
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [active, refresh]);

  return { status: enabled ? status : null, refresh };
}
