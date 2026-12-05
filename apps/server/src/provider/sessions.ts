import type { Db } from "../db.ts";
import { getThread } from "../projection.ts";
import { getProviderSession, putProviderSession } from "../providerSessions.ts";
import type { Ingestor } from "./ingestor.ts";
import type {
  McpServerConfig,
  ProviderAdapter,
  ProviderSession,
} from "@zulv/provider-core/server/adapter";

export interface SessionsOptions {
  readonly db: Db;
  /** 给 agent 接上 ADE 自己的 MCP 服务;没有就不接。 */
  readonly mcp?: {
    serversFor(threadId: string, projectId: string): McpServerConfig[];
    revokeThread(threadId: string): void;
  };
  readonly adapter: ProviderAdapter;
  readonly ingestor: Ingestor;
  /** interrupt 之后等多久还没收到 turn.terminal,就杀进程并自己补发。 */
  readonly interruptWatchdogMs?: number;
}

/** threadId → 会话(子进程)。子进程退出后从表里删除,下次 ensure 开新会话。 */
export function createSessions({
  db,
  mcp,
  adapter,
  ingestor,
  interruptWatchdogMs = 10_000,
}: SessionsOptions) {
  const sessions = new Map<string, ProviderSession>();
  const opening = new Map<
    string,
    Promise<{ session: ProviderSession; created: boolean; resumed: boolean }>
  >();
  const watchdogs = new Map<string, ReturnType<typeof setTimeout>>();

  const clearWatchdog = (threadId: string) => {
    const timer = watchdogs.get(threadId);
    if (timer !== undefined) clearTimeout(timer);
    watchdogs.delete(threadId);
  };

  async function open(threadId: string, cwd: string) {
    // 上次存下的会话 id:能接回就接回(服务端重启、agent 进程退出之后),接不回由适配器开新会话
    const stored = getProviderSession(db, threadId, adapter.id);
    const projectId = getThread(db, threadId)?.projectId;
    let session;
    try {
      session = await adapter.openSession({
        threadId,
        cwd,
        ...(stored === null ? {} : { resume: stored }),
        ...(projectId === undefined || mcp === undefined
          ? {}
          : { mcpServers: () => mcp.serversFor(threadId, projectId) }),
      });
    } catch (error) {
      mcp?.revokeThread(threadId);
      throw error;
    }
    putProviderSession(db, threadId, adapter.id, session.nativeSessionId);
    session.onEvent((event) => {
      if (event.type === "turn.terminal") clearWatchdog(threadId);
      ingestor.handle(threadId, event);
    });
    session.onClosed(() => {
      if (sessions.get(threadId) === session) {
        sessions.delete(threadId);
        mcp?.revokeThread(threadId);
      }
      clearWatchdog(threadId);
    });
    sessions.set(threadId, session);
    return { session, created: true, resumed: session.resumed };
  }

  return {
    get: (threadId: string): ProviderSession | undefined => sessions.get(threadId),

    count: (): number => sessions.size,

    /** `created`:这次新开了 agent 进程;`resumed`:并且接回了此前的对话(否则 agent 不记得)。 */
    async ensure(threadId: string, cwd: string) {
      const existing = sessions.get(threadId);
      if (existing !== undefined) return { session: existing, created: false, resumed: true };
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

    /** 关掉某个线程的 agent 会话(线程被删除时用)。没有会话就什么也不做。 */
    async closeThread(threadId: string): Promise<void> {
      clearWatchdog(threadId);
      const session = sessions.get(threadId);
      sessions.delete(threadId);
      mcp?.revokeThread(threadId);
      await session?.close();
    },

    async closeAll(): Promise<void> {
      for (const threadId of [...watchdogs.keys()]) clearWatchdog(threadId);
      const all = [...sessions.values()];
      for (const threadId of sessions.keys()) mcp?.revokeThread(threadId);
      sessions.clear();
      await Promise.allSettled(all.map((session) => session.close()));
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
