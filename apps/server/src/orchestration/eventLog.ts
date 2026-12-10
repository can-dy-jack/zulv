import { DomainEvent } from "@zulv/contracts";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import type { Db } from "../persistence/db.ts";

export interface StoredEvent {
  readonly sequence: number;
  readonly event: DomainEvent;
}

export interface Receipt {
  readonly commandId: string;
  readonly status: "accepted" | "rejected";
  readonly resultSequence: number;
  readonly error: string | null;
}

const decodeEvent = Schema.decodeUnknownSync(DomainEvent);

interface EventRow {
  sequence: number;
  thread_id: string;
  event_type: string;
  occurred_at: string;
  payload_json: string;
}

const toStored = (row: EventRow): StoredEvent => ({
  sequence: row.sequence,
  event: decodeEvent({
    type: row.event_type,
    threadId: row.thread_id,
    occurredAt: row.occurred_at,
    payload: JSON.parse(row.payload_json),
  }),
});

export function appendEvent(db: Db, commandId: string | null, event: DomainEvent): StoredEvent {
  const row = db
    .prepare(
      `INSERT INTO events (event_id, command_id, thread_id, event_type, occurred_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING sequence`,
    )
    .get(
      randomUUID(),
      commandId,
      event.threadId,
      event.type,
      event.occurredAt,
      JSON.stringify(event.payload),
    ) as { sequence: number };
  return { sequence: row.sequence, event };
}

export function readEventsAfter(db: Db, threadId: string, after: number): StoredEvent[] {
  return (
    db
      .prepare(
        `SELECT sequence, thread_id, event_type, occurred_at, payload_json
         FROM events WHERE thread_id = ? AND sequence > ? ORDER BY sequence`,
      )
      .all(threadId, after) as unknown as EventRow[]
  ).map(toStored);
}

export function countEventsAfter(db: Db, threadId: string, after: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM events WHERE thread_id = ? AND sequence > ?")
    .get(threadId, after) as { n: number };
  return row.n;
}

export function readAllEventsAfter(
  db: Db,
  after: number,
  types: ReadonlyArray<string>,
): StoredEvent[] {
  return (
    db
      .prepare(
        `SELECT sequence, thread_id, event_type, occurred_at, payload_json FROM events
         WHERE sequence > ? AND event_type IN (${types.map(() => "?").join(", ")}) ORDER BY sequence`,
      )
      .all(after, ...types) as unknown as EventRow[]
  ).map(toStored);
}

export function countAllEventsAfter(db: Db, after: number): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM events WHERE sequence > ?").get(after) as {
    n: number;
  };
  return row.n;
}

/** 某线程最高的事件序号;不传线程则是全局最高。没有事件时为 0。 */
export function latestSequence(db: Db, threadId?: string): number {
  const row = (
    threadId === undefined
      ? db.prepare("SELECT MAX(sequence) AS s FROM events").get()
      : db.prepare("SELECT MAX(sequence) AS s FROM events WHERE thread_id = ?").get(threadId)
  ) as { s: number | null };
  return row.s ?? 0;
}

export function prunedThrough(db: Db): number {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'pruned_through'").get() as
    | { value: string }
    | undefined;
  return Number(row?.value ?? 0);
}

/** 保留最近 `keep` 个序号的事件;投影才是事实来源,事件表只是续传窗口。 */
export function pruneEvents(db: Db, keep: number): number {
  const boundary = latestSequence(db) - keep;
  if (boundary <= prunedThrough(db)) return 0;
  const result = db.prepare("DELETE FROM events WHERE sequence <= ?").run(boundary);
  db.prepare("UPDATE meta SET value = ? WHERE key = 'pruned_through'").run(String(boundary));
  return Number(result.changes);
}

interface ReceiptRow {
  command_id: string;
  status: "accepted" | "rejected";
  result_sequence: number;
  error: string | null;
}

export function getReceipt(db: Db, commandId: string): Receipt | null {
  const row = db.prepare("SELECT * FROM command_receipts WHERE command_id = ?").get(commandId) as
    | ReceiptRow
    | undefined;
  return row === undefined
    ? null
    : {
        commandId: row.command_id,
        status: row.status,
        resultSequence: row.result_sequence,
        error: row.error,
      };
}

export function insertReceipt(
  db: Db,
  input: {
    commandId: string;
    threadId: string;
    commandType: string;
    acceptedAt: string;
    status: "accepted" | "rejected";
    resultSequence: number;
    error: string | null;
  },
): Receipt {
  db.prepare(
    `INSERT INTO command_receipts
       (command_id, thread_id, command_type, accepted_at, result_sequence, status, error)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.commandId,
    input.threadId,
    input.commandType,
    input.acceptedAt,
    input.resultSequence,
    input.status,
    input.error,
  );
  return {
    commandId: input.commandId,
    status: input.status,
    resultSequence: input.resultSequence,
    error: input.error,
  };
}
