import { nowIso, type Db } from "../persistence/db.ts";

/** 线程对应的 provider 会话 id:服务端重启或 agent 进程退出后,用它接回原来的对话。 */
export function getProviderSession(db: Db, threadId: string, provider: string): string | null {
  const row = db
    .prepare("SELECT native_session_id FROM provider_sessions WHERE thread_id = ? AND provider = ?")
    .get(threadId, provider) as { native_session_id: string } | undefined;
  return row?.native_session_id ?? null;
}

/** 会话 id 变了(新开的会话)游标清零,没变(接回的)保留。 */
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
       synced_run_ordinal = CASE
         WHEN native_session_id = excluded.native_session_id THEN synced_run_ordinal ELSE 0 END,
       native_session_id = excluded.native_session_id, updated_at = excluded.updated_at`,
  ).run(threadId, provider, nativeSessionId, nowIso());
}

/** 这个会话已经看过到第几个 run;没有记录就是 0。 */
export function getSyncedRunOrdinal(db: Db, threadId: string, provider: string): number {
  const row = db
    .prepare(
      "SELECT synced_run_ordinal AS ordinal FROM provider_sessions WHERE thread_id = ? AND provider = ?",
    )
    .get(threadId, provider) as { ordinal: number } | undefined;
  return row?.ordinal ?? 0;
}

/** 推进游标(只增不减)。 */
export function markSessionSynced(
  db: Db,
  threadId: string,
  provider: string,
  runOrdinal: number,
): void {
  db.prepare(
    `UPDATE provider_sessions SET synced_run_ordinal = MAX(synced_run_ordinal, ?)
     WHERE thread_id = ? AND provider = ?`,
  ).run(runOrdinal, threadId, provider);
}

/** 丢掉线程在某个命名空间下的会话记录(下次开新会话,不再接回)。 */
export function deleteProviderSession(db: Db, threadId: string, provider: string): void {
  db.prepare("DELETE FROM provider_sessions WHERE thread_id = ? AND provider = ?").run(
    threadId,
    provider,
  );
}
