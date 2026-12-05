import { nowIso, type Db } from "./db.ts";

/** 线程对应的 provider 会话 id:服务端重启或 agent 进程退出后,用它接回原来的对话。 */
export function getProviderSession(db: Db, threadId: string, provider: string): string | null {
  const row = db
    .prepare("SELECT native_session_id FROM provider_sessions WHERE thread_id = ? AND provider = ?")
    .get(threadId, provider) as { native_session_id: string } | undefined;
  return row?.native_session_id ?? null;
}

export function putProviderSession(
  db: Db,
  threadId: string,
  provider: string,
  nativeSessionId: string,
): void {
  db.prepare(
    `INSERT INTO provider_sessions (thread_id, provider, native_session_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(thread_id, provider) DO UPDATE SET
       native_session_id = excluded.native_session_id, updated_at = excluded.updated_at`,
  ).run(threadId, provider, nativeSessionId, nowIso());
}
