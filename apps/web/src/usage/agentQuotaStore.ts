import { createStore } from "@zulv/client-runtime/store";
import type { AgentQuotaSnapshot, AgentQuotaTargetList, QuotaMethod } from "@zulv/contracts";
import { useSyncExternalStore } from "react";
import { connection } from "../state/runtime.ts";

// 对话右上角的"用量"按钮用的小仓库:一次只查一个 agent,结果按 agent 缓存,多个对话共用。
// 弹窗里的总览(`UsageDialog`)自己管自己的状态,不走这里。

export interface AgentQuotaEntry {
  readonly quota: AgentQuotaSnapshot | null;
  readonly loading: boolean;
  readonly failure: string | null;
  /** 上次查到(成功或失败)的时间(毫秒);没查过是 0。 */
  readonly fetchedAt: number;
}

const EMPTY: AgentQuotaEntry = { quota: null, loading: false, failure: null, fetchedAt: 0 };
const TARGETS_MAX_AGE_MS = 60_000;

const entries = createStore<ReadonlyMap<string, AgentQuotaEntry>>(new Map());
const targets = createStore<{
  readonly list: AgentQuotaTargetList;
  readonly fetchedAt: number;
} | null>(null);
let targetsInflight = false;

const patch = (agentId: string, next: Partial<AgentQuotaEntry>) =>
  entries.setState((current) =>
    new Map(current).set(agentId, { ...(current.get(agentId) ?? EMPTY), ...next }),
  );

/** 哪些 agent 能查额度(不起进程,很快);隔一会儿才重新问,agent 开关变了也能跟上。 */
export function loadQuotaTargets(force = false): void {
  const current = targets.getState();
  if (
    targetsInflight ||
    (!force && current !== null && Date.now() - current.fetchedAt < TARGETS_MAX_AGE_MS)
  )
    return;
  targetsInflight = true;
  connection.request("getAgentQuotaTargets", {}).then(
    (list) => {
      targetsInflight = false;
      targets.setState({ list, fetchedAt: Date.now() });
    },
    () => {
      targetsInflight = false;
    },
  );
}

/** 查一个 agent 的额度;已经在查就不重复发。`refresh` 让服务端跳过它的缓存。 */
export function fetchAgentQuota(agentId: string, refresh = false): void {
  if (entries.getState().get(agentId)?.loading === true) return;
  patch(agentId, { loading: true, failure: null });
  connection.request("getAgentQuotas", { agentId, refresh }).then(
    (result) =>
      patch(agentId, {
        quota: result.quotas[0] ?? null,
        loading: false,
        failure: null,
        fetchedAt: Date.now(),
      }),
    (reason: unknown) =>
      patch(agentId, {
        loading: false,
        failure: reason instanceof Error ? reason.message : String(reason),
        fetchedAt: Date.now(),
      }),
  );
}

/** 没查过或结果太旧才查(`maxAgeMs` 内的直接用缓存)。 */
export function ensureAgentQuota(agentId: string, maxAgeMs: number): void {
  const entry = entries.getState().get(agentId) ?? EMPTY;
  if (entry.loading || (entry.fetchedAt > 0 && Date.now() - entry.fetchedAt < maxAgeMs)) return;
  fetchAgentQuota(agentId);
}

export const useAgentQuotaEntry = (agentId: string | null): AgentQuotaEntry => {
  const getSnapshot = () => (agentId === null ? EMPTY : (entries.getState().get(agentId) ?? EMPTY));
  return useSyncExternalStore((listener) => entries.subscribe(listener), getSnapshot, getSnapshot);
};

/** auto:轻量探测,可以自动查;heavy:成本高,只能手动查(带取数方式);none:这个 agent 没有额度探测;unknown:还没问到。 */
export type QuotaSupport =
  | { readonly kind: "unknown" | "none" | "auto" }
  | { readonly kind: "heavy"; readonly method: QuotaMethod };

export function useQuotaSupport(agentId: string | null): QuotaSupport {
  const getSnapshot = () => targets.getState();
  const state = useSyncExternalStore(
    (listener) => targets.subscribe(listener),
    getSnapshot,
    getSnapshot,
  );
  if (state === null) return { kind: "unknown" };
  if (agentId !== null && state.list.agentIds.includes(agentId)) return { kind: "auto" };
  const heavy = state.list.heavy.find((item) => item.agentId === agentId);
  return heavy === undefined ? { kind: "none" } : { kind: "heavy", method: heavy.method };
}
