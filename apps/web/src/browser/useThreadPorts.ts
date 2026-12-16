import type { PortStreamItem, ThreadPort } from "@zulv/contracts";
import { useEffect, useRef, useState } from "react";
import { connection } from "../state/runtime.ts";
import { freshPorts } from "./threadPorts.ts";

/**
 * 订阅线程里检测到的本机服务(服务端每隔几秒查一次线程的终端和 agent 起的进程在监听哪些端口)。
 * 第一份是基线;之后新出现的端口交给 `onFresh`(断线重连不重置基线,换线程才重置)。
 * `enabled` 为 false 时不订阅(服务端也就不查),返回 null;还没收到第一份也是 null。
 */
export function useThreadPorts({
  threadId,
  enabled,
  onFresh,
}: {
  readonly threadId: string;
  readonly enabled: boolean;
  readonly onFresh: (ports: ThreadPort[]) => void;
}): ReadonlyArray<ThreadPort> | null {
  const [ports, setPorts] = useState<ReadonlyArray<ThreadPort> | null>(null);
  const latest = useRef(onFresh);
  latest.current = onFresh;
  useEffect(() => {
    setPorts(null);
    if (!enabled) return;
    let known: Set<number> | null = null;
    return connection.subscribe({
      method: "subscribePorts",
      params: () => ({ threadId }),
      onItem: (raw) => {
        const item = raw as PortStreamItem;
        if (item.kind !== "ports") return;
        const fresh = freshPorts(known, item.ports);
        known = new Set(item.ports.map((port) => port.port));
        setPorts(item.ports);
        if (fresh.length > 0) latest.current(fresh);
      },
    });
  }, [threadId, enabled]);
  return ports;
}
