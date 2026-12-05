import type { Ingestor } from "./ingestor.ts";
import type { ProviderAdapter, ProviderSession } from "@zulv/provider-core/server/adapter";

export interface SessionsOptions {
  readonly adapter: ProviderAdapter;
  readonly ingestor: Ingestor;
  /** interrupt 之后等多久还没收到 turn.terminal,就杀进程并自己补发。 */
  readonly interruptWatchdogMs?: number;
}

/** threadId → 会话(子进程)。子进程退出后从表里删除,下次 ensure 开新会话。 */
export function createSessions({
  adapter,
  ingestor,
  interruptWatchdogMs = 10_000,
}: SessionsOptions) {
  const sessions = new Map<string, ProviderSession>();
  const opening = new Map<string, Promise<{ session: ProviderSession; created: boolean }>>();
  const watchdogs = new Map<string, ReturnType<typeof setTimeout>>();

  const clearWatchdog = (threadId: string) => {
    const timer = watchdogs.get(threadId);
    if (timer !== undefined) clearTimeout(timer);
    watchdogs.delete(threadId);
  };

  async function open(threadId: string, cwd: string) {
    const session = await adapter.openSession({ threadId, cwd });
    session.onEvent((event) => {
      if (event.type === "turn.terminal") clearWatchdog(threadId);
      ingestor.handle(threadId, event);
    });
    session.onClosed(() => {
      if (sessions.get(threadId) === session) sessions.delete(threadId);
      clearWatchdog(threadId);
    });
    sessions.set(threadId, session);
    return { session, created: true };
  }

  return {
    get: (threadId: string): ProviderSession | undefined => sessions.get(threadId),

    count: (): number => sessions.size,

    /** `created` 表示这是一个新会话:agent 不记得此前的对话。 */
    async ensure(threadId: string, cwd: string) {
      const existing = sessions.get(threadId);
      if (existing !== undefined) return { session: existing, created: false };
      let pending = opening.get(threadId);
      if (pending === undefined) {
        pending = open(threadId, cwd).finally(() => opening.delete(threadId));
        opening.set(threadId, pending);
      }
      return pending;
    },

    /** 请求停止当前回合;到点还没结束就强杀、丢弃会话,并补发 turn.terminal。 */
    interrupt(threadId: string, runId: string): void {
      const session = sessions.get(threadId);
      if (session === undefined) return;
      session.interruptTurn();
      clearWatchdog(threadId);
      const timer = setTimeout(() => {
        watchdogs.delete(threadId);
        sessions.delete(threadId);
        void session.close();
        ingestor.handle(threadId, {
          type: "turn.terminal",
          runId,
          status: "interrupted",
          error: null,
        });
      }, interruptWatchdogMs);
      watchdogs.set(threadId, timer);
    },

    async closeAll(): Promise<void> {
      for (const threadId of [...watchdogs.keys()]) clearWatchdog(threadId);
      const all = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(all.map((session) => session.close()));
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
