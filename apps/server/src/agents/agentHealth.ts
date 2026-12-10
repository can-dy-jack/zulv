import type { AgentRegistry } from "./agents.ts";

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_RETRY_MS = 30_000;

/** 后台检查出错(例如关闭时库已经关了)不该变成未处理的拒绝。 */
const ignore = (): void => {};

export interface AgentHealthOptions {
  readonly agents: AgentRegistry;
  /** 定时检查的间隔;默认 5 分钟(和 Dispatch 一样)。 */
  readonly intervalMs?: number;
  /** 原本好的 agent 这次检查失败后,隔多久重查一次;默认 30 秒。 */
  readonly retryMs?: number;
  /** 有人在用才检查(例如有客户端连着);没传就总是检查。启动时的第一次检查不看它。 */
  readonly shouldRun?: () => boolean;
}

/**
 * 后台检查开着且装了的 agent 的状态(版本、能否启动),照 Dispatch:只做不开会话的检查,
 * 启动时检查一次,之后定时检查;确认过没登录的会升级成 `deep`(开临时会话),这样用户登录之后不用手动刷新也能恢复;
 * 原本好的 agent 偶尔失败一次先不显示,过一会儿重查。返回停止函数。
 */
export function startAgentHealth({
  agents,
  intervalMs = DEFAULT_INTERVAL_MS,
  retryMs = DEFAULT_RETRY_MS,
  shouldRun = () => true,
}: AgentHealthOptions): () => void {
  let stopped = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!stopped) run();
    }, ms);
    timer.unref();
    timers.add(timer);
  };

  const checkOne = async (agentId: string): Promise<void> => {
    const known = agents.list().agents.find((agent) => agent.id === agentId);
    if (known === undefined || !known.enabled || !known.installed) return;
    const { deferred } = await agents
      .refresh(agentId, {
        deep: known.auth === "unauthenticated",
        deferFailure: true,
      })
      .catch(() => ({ deferred: false }));
    if (deferred) later(retryMs, () => void checkOne(agentId).catch(ignore));
  };

  const checkAll = async (): Promise<void> => {
    for (const agent of agents.list().agents) {
      if (stopped) return;
      await checkOne(agent.id);
    }
  };

  void checkAll().catch(ignore);
  const interval = setInterval(() => {
    if (shouldRun()) void checkAll().catch(ignore);
  }, intervalMs);
  interval.unref();

  return () => {
    stopped = true;
    clearInterval(interval);
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
}
