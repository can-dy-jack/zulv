import type { SlashCommand } from "@zulv/contracts";
import { useEffect, useReducer } from "react";
import { connection } from "../state/runtime.ts";

export interface SlashTarget {
  readonly agentId: string;
  readonly projectId: string;
  /** 已经有线程时带上:它的会话开着就用会话报的。 */
  readonly threadId?: string;
}

const keyOf = (target: SlashTarget) =>
  [target.agentId, target.projectId, target.threadId ?? ""].join("\0");

/** 上次拿到的列表:再打开 `/` 时先显示它,同时去取(服务端 5 分钟内读过就直接给,否则开临时会话读)。 */
const cache = new Map<string, ReadonlyArray<SlashCommand>>();
const inflight = new Map<string, Promise<void>>();

/** agent 的 `/` 命令。`active`(要用到列表)时去取一次;`loading` 是第一次还没取到,`known` 是取到过。 */
export function useSlashCommands(
  target: SlashTarget | null,
  active: boolean,
): {
  readonly commands: ReadonlyArray<SlashCommand>;
  readonly loading: boolean;
  readonly known: boolean;
} {
  const key = target === null ? null : keyOf(target);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!active || target === null || key === null) return;
    let live = true;
    let pending = inflight.get(key);
    if (pending === undefined) {
      pending = connection
        .request("listSlashCommands", {
          agentId: target.agentId,
          projectId: target.projectId,
          ...(target.threadId === undefined ? {} : { threadId: target.threadId }),
        })
        .then(
          (commands) => void cache.set(key, commands),
          () => {},
        )
        .finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    refresh();
    void pending.then(() => live && refresh());
    return () => {
      live = false;
    };
    // target 的内容都在 key 里
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key]);
  const cached = key === null ? undefined : cache.get(key);
  return {
    commands: cached ?? [],
    known: cached !== undefined,
    loading: key !== null && cached === undefined && inflight.has(key),
  };
}
