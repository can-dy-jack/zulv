import type { EffectRequest, EffectType } from "@zulv/contracts";
import { randomUUID } from "node:crypto";
import { nowIso, tx, type Db } from "./db.ts";

export interface OutboxRow {
  readonly effect_id: string;
  readonly command_id: string | null;
  readonly thread_id: string;
  readonly effect_type: EffectType;
  readonly payload_json: string;
  readonly status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  readonly attempt_count: number;
  readonly available_at: string;
  readonly last_error: string | null;
}

/** 依赖一个已死子进程的副作用:进程丢失后作废;其余可以重放。 */
export const PROCESS_BOUND_EFFECT_TYPES: ReadonlyArray<EffectType> = [
  "provider-turn.start",
  "provider-turn.interrupt",
  "runtime-request.respond",
];
export const REPLAY_SAFE_EFFECT_TYPES: ReadonlyArray<EffectType> = [
  "checkpoint.capture",
  "thread.cleanup",
];

export function enqueue(
  db: Db,
  commandId: string | null,
  threadId: string,
  effect: EffectRequest,
): string {
  const effectId = randomUUID();
  const now = nowIso();
  const { type, ...payload } = effect;
  db.prepare(
    `INSERT INTO effect_outbox
       (effect_id, command_id, thread_id, effect_type, payload_json, status, available_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  ).run(effectId, commandId, threadId, type, JSON.stringify(payload), now, now, now);
  return effectId;
}

/** 原子地把一行从 pending 改成 running。同一线程已有 running 的副作用时不认领,保证线程内串行。 */
export function claimNext(db: Db): OutboxRow | undefined {
  const now = nowIso();
  return db
    .prepare(
      `UPDATE effect_outbox
       SET status = 'running', attempt_count = attempt_count + 1, updated_at = ?
       WHERE effect_id = (
         SELECT c.effect_id FROM effect_outbox c
         WHERE c.status = 'pending' AND c.available_at <= ?
           AND NOT EXISTS (
             SELECT 1 FROM effect_outbox r WHERE r.thread_id = c.thread_id AND r.status = 'running'
           )
         ORDER BY c.available_at, c.created_at, c.rowid
         LIMIT 1
       )
       RETURNING *`,
    )
    .get(now, now) as OutboxRow | undefined;
}

export function settle(
  db: Db,
  effectId: string,
  status: "succeeded" | "failed",
  error?: string,
): void {
  db.prepare(
    "UPDATE effect_outbox SET status = ?, updated_at = ?, last_error = ? WHERE effect_id = ?",
  ).run(status, nowIso(), error ?? null, effectId);
}

export function retryLater(db: Db, effectId: string, delayMs: number, error: string): void {
  const now = Date.now();
  db.prepare(
    "UPDATE effect_outbox SET status = 'pending', available_at = ?, updated_at = ?, last_error = ? WHERE effect_id = ?",
  ).run(new Date(now + delayMs).toISOString(), new Date(now).toISOString(), error, effectId);
}

/** 取消某线程某类型尚未开始的副作用(已在 running 的不动)。 */
export function cancelUnsettled(db: Db, threadId: string, type: EffectType): void {
  db.prepare(
    `UPDATE effect_outbox SET status = 'cancelled', updated_at = ?
     WHERE thread_id = ? AND effect_type = ? AND status = 'pending'`,
  ).run(nowIso(), threadId, type);
}

/** 最早的、尚未到期的 pending 副作用的时间;用来设定时唤醒。 */
export function nextAvailableAt(db: Db): string | null {
  const row = db
    .prepare("SELECT MIN(available_at) AS t FROM effect_outbox WHERE status = 'pending'")
    .get() as { t: string | null };
  return row.t;
}

const placeholders = (items: ReadonlyArray<unknown>) => items.map(() => "?").join(", ");

/** 启动时的对账:作废依赖已死进程的副作用,重新排队可安全重做的。 */
export function reconcileAfterRestart(db: Db): void {
  const now = nowIso();
  tx(db, () => {
    db.prepare(
      `UPDATE effect_outbox SET status = 'cancelled', updated_at = ?,
         last_error = 'Cancelled because the server process ended before the effect completed.'
       WHERE status IN ('pending', 'running')
         AND effect_type IN (${placeholders(PROCESS_BOUND_EFFECT_TYPES)})`,
    ).run(now, ...PROCESS_BOUND_EFFECT_TYPES);
    db.prepare(
      `UPDATE effect_outbox SET status = 'pending', available_at = ?, updated_at = ?
       WHERE status = 'running' AND effect_type IN (${placeholders(REPLAY_SAFE_EFFECT_TYPES)})`,
    ).run(now, now, ...REPLAY_SAFE_EFFECT_TYPES);
  });
}
