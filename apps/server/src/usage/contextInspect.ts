import type { ContextBreakdown, ThreadStats } from "@zulv/contracts";
import { isActiveRunStatus } from "@zulv/contracts";
import type { ContextBreakdownInfo, ProviderSession } from "@zulv/provider-core/server/adapter";
import type { Db } from "../persistence/db.ts";
import { getThread, listThreadRuns } from "../orchestration/projection.ts";

/** 同一个线程两次探测至少隔多久。 */
export const INSPECT_INTERVAL_MS = 30_000;

interface Cached {
  readonly data: ContextBreakdown | null;
  /** 探测时线程的状态(最近结束的回合 + 已用 token):变了就算过期。 */
  readonly key: string;
  readonly at: number;
}

export interface ContextInspectorOptions {
  readonly db: Db;
  /** 线程眼下活着的会话;没开着就不探测(不为它去起 agent 进程)。 */
  readonly session: (threadId: string) => ProviderSession | undefined;
  /** 线程现在用的 agent。 */
  readonly agentOf: (threadId: string) => string;
  readonly now?: () => number;
}

/**
 * 上下文构成(Claude 的 `/context`)的探测和缓存。只由客户端在用户看得见时发起(RPC `inspectThreadContext`):
 * 每次探测都会在 Claude 的会话记录里留一条很短的本地命令,所以同一状态不重复探、最多 30 秒一次;
 * 会话没开着、正在跑回合时直接给缓存。换了 agent 之后旧的结果不再给。
 */
export function createContextInspector({
  db,
  session,
  agentOf,
  now = Date.now,
}: ContextInspectorOptions) {
  const cache = new Map<string, Cached>();
  const pending = new Map<string, Promise<ContextBreakdown | null>>();

  function stateOf(threadId: string): { key: string; active: boolean } {
    const runs = listThreadRuns(db, threadId);
    const finished = runs.filter((run) => run.completedAt !== null).at(-1);
    return {
      key: `${finished?.id ?? ""}:${getThread(db, threadId)?.context?.used ?? ""}`,
      active: runs.some((run) => isActiveRunStatus(run.status)),
    };
  }

  const cachedOf = (threadId: string): Cached | undefined => {
    const entry = cache.get(threadId);
    return entry?.data != null && entry.data.agentId !== agentOf(threadId) ? undefined : entry;
  };

  async function probe(
    threadId: string,
    inspect: () => Promise<ContextBreakdownInfo | null>,
    key: string,
  ): Promise<ContextBreakdown | null> {
    const agentId = agentOf(threadId);
    const result = await inspect().catch(() => null);
    const data: ContextBreakdown | null =
      result === null ? null : { ...result, measuredAt: now(), agentId };
    // 读不出来时保留上一次的结果(只更新时间,免得马上又探)
    const previous = cachedOf(threadId);
    cache.set(threadId, { data: data ?? previous?.data ?? null, key, at: now() });
    return data ?? previous?.data ?? null;
  }

  return {
    /** 给 `getThreadStats`:不探测,只给缓存和能不能探。 */
    snapshot(threadId: string): ThreadStats["breakdown"] {
      const entry = cachedOf(threadId);
      const supported = session(threadId)?.inspectContext !== undefined || entry?.data != null;
      return {
        supported,
        data: entry?.data ?? null,
        stale: entry === undefined || entry.key !== stateOf(threadId).key,
      };
    },

    async inspect(threadId: string): Promise<ContextBreakdown | null> {
      const entry = cachedOf(threadId);
      const live = session(threadId);
      const inspect = live?.inspectContext?.bind(live);
      const { key, active } = stateOf(threadId);
      if (inspect === undefined || active) return entry?.data ?? null;
      if (entry !== undefined && (entry.key === key || now() - entry.at < INSPECT_INTERVAL_MS))
        return entry.data;
      const running = pending.get(threadId);
      if (running !== undefined) return running;
      const next = probe(threadId, inspect, key).finally(() => pending.delete(threadId));
      pending.set(threadId, next);
      return next;
    },
  };
}

export type ContextInspector = ReturnType<typeof createContextInspector>;
