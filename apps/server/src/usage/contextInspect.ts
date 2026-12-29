import type { ContextBreakdown, ThreadStats } from "@zulv/contracts";
import { ContextBreakdown as ContextBreakdownSchema, isActiveRunStatus } from "@zulv/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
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

const decodeBreakdown = Schema.decodeUnknownOption(Schema.fromJsonString(ContextBreakdownSchema));

/**
 * 上下文构成(Claude 的 `/context`)的探测和缓存。只由客户端在用户看得见时发起(RPC `inspectThreadContext`):
 * 每次探测都会在 Claude 的会话记录里留一条很短的本地命令,所以同一状态不重复探、最多 30 秒一次;
 * 会话没开着、正在跑回合时直接给缓存。换了 agent 之后旧的结果不再给。
 * 每个线程最近一次探到的结果存在 `context_breakdowns` 表里:重启服务端、会话关掉之后还看得到(内存里的只是它的副本)。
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

  /** 内存里没有就读库里存的那份(读坏了当没有)。 */
  function stored(threadId: string): Cached | undefined {
    if (cache.has(threadId)) return cache.get(threadId);
    const row = db
      .prepare("SELECT state_key, data_json FROM context_breakdowns WHERE thread_id = ?")
      .get(threadId) as { state_key: string; data_json: string } | undefined;
    if (row === undefined) return undefined;
    const data = Option.getOrNull(decodeBreakdown(row.data_json));
    if (data === null) return undefined;
    const entry = { data, key: row.state_key, at: data.measuredAt };
    cache.set(threadId, entry);
    return entry;
  }

  function save(threadId: string, data: ContextBreakdown, key: string): void {
    try {
      db.prepare(
        `INSERT INTO context_breakdowns (thread_id, agent_id, state_key, data_json, measured_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET agent_id = excluded.agent_id,
           state_key = excluded.state_key, data_json = excluded.data_json,
           measured_at = excluded.measured_at`,
      ).run(threadId, data.agentId, key, JSON.stringify(data), data.measuredAt);
    } catch (error) {
      // 存不下只是下次重启后看不到,不影响这一次
      console.warn("could not save the context breakdown:", error);
    }
  }

  /** 按百分比报的构成(Kiro)换算成 token;窗口大小不知道就当没读到。 */
  function resolvePercents(
    threadId: string,
    info: ContextBreakdownInfo,
  ): ContextBreakdownInfo | null {
    if (!info.categories.some((category) => category.percent !== undefined)) return info;
    const size = getThread(db, threadId)?.context?.size ?? null;
    if (size === null) return null;
    const categories = info.categories.map(({ percent = 0, key, label }) => ({
      key,
      label,
      tokens: Math.round((percent / 100) * size),
    }));
    const used = categories.reduce((sum, category) => sum + category.tokens, 0);
    return { ...info, categories, used, size };
  }

  const cachedOf = (threadId: string): Cached | undefined => {
    const entry = stored(threadId);
    return entry?.data != null && entry.data.agentId !== agentOf(threadId) ? undefined : entry;
  };

  async function probe(
    threadId: string,
    inspect: () => Promise<ContextBreakdownInfo | null>,
    key: string,
  ): Promise<ContextBreakdown | null> {
    const agentId = agentOf(threadId);
    const reported = await inspect().catch(() => null);
    const result = reported === null ? null : resolvePercents(threadId, reported);
    const data: ContextBreakdown | null =
      result === null ? null : { ...result, measuredAt: now(), agentId };
    // 读不出来时保留上一次的结果(只更新时间,免得马上又探)
    const previous = cachedOf(threadId);
    cache.set(threadId, { data: data ?? previous?.data ?? null, key, at: now() });
    if (data !== null) save(threadId, data, key);
    return data ?? previous?.data ?? null;
  }

  return {
    /** 给 `getThreadStats`:不探测,只给存下的结果和现在能不能重新探(要有开着的、会报构成的会话)。 */
    snapshot(threadId: string): ThreadStats["breakdown"] {
      const entry = cachedOf(threadId);
      const supported = session(threadId)?.inspectContext !== undefined;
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
