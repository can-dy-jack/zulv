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
  clearRunAnchors(db, threadId, provider);
}

// ---- 原生分支(只有 `capabilities.branching` 的 agent,现在是 pi、Claude、Codex;opencode 不报锚点,只有整段复制) ----
// 每个回合开始时记一行锚点(`beginRunAnchor`,anchor 先空着,agent 报了 `turn.anchor` 再填)。回退、分支到新对话时
// 不再一律作废会话,而是记下"下次开会话时在原会话上截到哪个锚点之前 / 从哪个会话复制"(`branch_json`),
// 游标改成被截掉的那个回合开始前的值,之后照常按游标补发它没看过的回合。锚点只记当前会话这一脉:
// 换成了无关的新会话就清掉(`clearRunAnchors`)。

/** 待做的原生分支:`from` 复制这个会话(分支到新对话),`before` 截到这个锚点之前。 */
export interface PendingBranch {
  readonly from?: string;
  readonly before?: string;
}

interface AnchorRow {
  readonly run_id: string;
  readonly ordinal: number;
  readonly synced_before: number;
  readonly anchor: string | null;
}

export function getPendingBranch(db: Db, threadId: string, provider: string): PendingBranch | null {
  const row = db
    .prepare("SELECT branch_json FROM provider_sessions WHERE thread_id = ? AND provider = ?")
    .get(threadId, provider) as { branch_json: string | null } | undefined;
  return row?.branch_json == null ? null : (JSON.parse(row.branch_json) as PendingBranch);
}

/** 原生分支做成了:记下新会话,游标保持(分支时已经改好),清掉待做的分支。 */
export function putBranchedSession(
  db: Db,
  threadId: string,
  provider: string,
  nativeSessionId: string,
): void {
  db.prepare(
    `UPDATE provider_sessions SET native_session_id = ?, branch_json = NULL, updated_at = ?
     WHERE thread_id = ? AND provider = ?`,
  ).run(nativeSessionId, nowIso(), threadId, provider);
}

/** 待做的分支没做成(开了新会话):不再做。 */
export function clearPendingBranch(db: Db, threadId: string, provider: string): void {
  db.prepare(
    "UPDATE provider_sessions SET branch_json = NULL WHERE thread_id = ? AND provider = ?",
  ).run(threadId, provider);
}

/** 回合开始:记下它的序号和开始前的游标,锚点等 agent 报上来。 */
export function beginRunAnchor(
  db: Db,
  input: {
    threadId: string;
    provider: string;
    runId: string;
    ordinal: number;
    syncedBefore: number;
  },
): void {
  db.prepare(
    `INSERT OR REPLACE INTO provider_run_anchors
       (thread_id, provider, run_id, ordinal, synced_before, anchor) VALUES (?, ?, ?, ?, ?, NULL)`,
  ).run(input.threadId, input.provider, input.runId, input.ordinal, input.syncedBefore);
}

/** agent 报的锚点(`turn.anchor`);回合开始时没记过(不是这一脉、已被回退掉)就不记。 */
export function setRunAnchor(
  db: Db,
  threadId: string,
  provider: string,
  runId: string,
  anchor: string,
): void {
  db.prepare(
    "UPDATE provider_run_anchors SET anchor = ? WHERE thread_id = ? AND provider = ? AND run_id = ?",
  ).run(anchor, threadId, provider, runId);
}

export function clearRunAnchors(db: Db, threadId: string, provider?: string): void {
  if (provider === undefined)
    db.prepare("DELETE FROM provider_run_anchors WHERE thread_id = ?").run(threadId);
  else
    db.prepare("DELETE FROM provider_run_anchors WHERE thread_id = ? AND provider = ?").run(
      threadId,
      provider,
    );
}

const anchorsOf = (db: Db, threadId: string, provider: string): AnchorRow[] =>
  db
    .prepare(
      `SELECT run_id, ordinal, synced_before, anchor FROM provider_run_anchors
       WHERE thread_id = ? AND provider = ? ORDER BY ordinal`,
    )
    .all(threadId, provider) as unknown as AnchorRow[];

/**
 * 这个 agent 在线程里序号 > `after` 的回合中最早那个的锚点行;那个回合没有锚点行(这个功能之前跑的、
 * 压缩回合)就是 null,没有这样的回合是 undefined。要在 run 还没从投影里删掉时调用。
 */
function firstAnchorAfter(
  db: Db,
  threadId: string,
  provider: string,
  after: number,
): AnchorRow | null | undefined {
  const run = db
    .prepare(
      `SELECT MIN(ordinal) AS ordinal FROM projection_runs
       WHERE thread_id = ? AND ordinal > ? AND json_extract(payload_json, '$.agentId') = ?`,
    )
    .get(threadId, after, provider) as { ordinal: number | null } | undefined;
  if (run?.ordinal == null) return undefined;
  return anchorsOf(db, threadId, provider).find((a) => a.ordinal === run.ordinal) ?? null;
}

const sessionsOf = (db: Db, threadId: string) =>
  db
    .prepare(
      `SELECT provider, native_session_id, synced_run_ordinal, branch_json
       FROM provider_sessions WHERE thread_id = ?`,
    )
    .all(threadId) as unknown as Array<{
    provider: string;
    native_session_id: string;
    synced_run_ordinal: number;
    branch_json: string | null;
  }>;

/**
 * 回退:序号 ≥ `fromOrdinal` 的 run 要被丢掉(在它们从投影里删掉之前调用)。每个 agent 的会话:
 * 没看过被丢的回合(游标 < fromOrdinal)就原样留着;看过、而它在被丢的回合里最早的那个有锚点,就记下截到那里,
 * 游标退回那个回合开始前;否则作废(下一回合开新会话,截断后的对话走 context handoff)。
 */
export function rewindProviderSessions(db: Db, threadId: string, fromOrdinal: number): void {
  for (const row of sessionsOf(db, threadId)) {
    if (row.synced_run_ordinal < fromOrdinal) continue;
    const first = firstAnchorAfter(db, threadId, row.provider, fromOrdinal - 1);
    if (first?.anchor == null) {
      deleteProviderSession(db, threadId, row.provider);
      continue;
    }
    const pending = row.branch_json === null ? {} : (JSON.parse(row.branch_json) as PendingBranch);
    db.prepare(
      `UPDATE provider_sessions SET branch_json = ?, synced_run_ordinal = ?
       WHERE thread_id = ? AND provider = ?`,
    ).run(
      JSON.stringify({ ...pending, before: first.anchor }),
      first.synced_before,
      threadId,
      row.provider,
    );
  }
  db.prepare("DELETE FROM provider_run_anchors WHERE thread_id = ? AND ordinal >= ?").run(
    threadId,
    fromOrdinal,
  );
}

/**
 * 分支到新对话:源线程序号 ≤ `throughOrdinal` 的 run 复制了过去,`runIds` 是旧 id → 新 id,`ordinals` 是
 * 旧序号 → 新序号(被取消的没复制,重新编号)。源线程里每个能分支的会话:之后还有它跑的回合,就复制后截到
 * 那个回合之前(要有锚点);没有就整个复制。新线程记一条待做的分支,游标、锚点换成新线程的编号。
 */
export function forkProviderSessions(
  db: Db,
  input: {
    sourceThreadId: string;
    threadId: string;
    throughOrdinal: number;
    runIds: ReadonlyMap<string, string>;
    ordinals: ReadonlyMap<number, number>;
  },
): void {
  // 源序号 → 新线程里"看过到第几个":复制过去的、序号不超过它的有几个
  const copied = [...input.ordinals.keys()];
  const mapOrdinal = (ordinal: number) => copied.filter((o) => o <= ordinal).length;
  for (const row of sessionsOf(db, input.sourceThreadId)) {
    // 源会话自己还有没做完的分支:它现在的样子和记录对不上,不复制
    if (row.branch_json !== null) continue;
    const anchors = anchorsOf(db, input.sourceThreadId, row.provider);
    // 没有锚点的会话(不能原生分支的 agent、这个功能之前的会话)不复制:不然两个线程会接回同一个会话
    if (anchors.length === 0) continue;
    const later = firstAnchorAfter(db, input.sourceThreadId, row.provider, input.throughOrdinal);
    if (later === undefined ? row.synced_run_ordinal > input.throughOrdinal : later?.anchor == null)
      continue;
    const branch: PendingBranch = {
      from: row.native_session_id,
      ...(later?.anchor == null ? {} : { before: later.anchor }),
    };
    const synced = mapOrdinal(later == null ? row.synced_run_ordinal : later.synced_before);
    db.prepare(
      `INSERT OR REPLACE INTO provider_sessions
         (thread_id, provider, native_session_id, updated_at, synced_run_ordinal, branch_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      input.threadId,
      row.provider,
      row.native_session_id,
      nowIso(),
      synced,
      JSON.stringify(branch),
    );
    for (const anchor of anchors) {
      const runId = input.runIds.get(anchor.run_id);
      const ordinal = input.ordinals.get(anchor.ordinal);
      if (anchor.ordinal > input.throughOrdinal || runId === undefined || ordinal === undefined)
        continue;
      db.prepare(
        `INSERT OR REPLACE INTO provider_run_anchors
           (thread_id, provider, run_id, ordinal, synced_before, anchor) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        input.threadId,
        row.provider,
        runId,
        ordinal,
        mapOrdinal(anchor.synced_before),
        anchor.anchor,
      );
    }
  }
}
