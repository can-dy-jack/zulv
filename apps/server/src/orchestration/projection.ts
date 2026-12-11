import {
  Checkpoint,
  Run,
  RuntimeRequest,
  Thread,
  ToolDetail,
  TurnItem,
  type DomainEvent,
  type ShellSnapshot,
  type ThreadProjection,
} from "@zulv/contracts";
import * as Schema from "effect/Schema";
import type { Db } from "../persistence/db.ts";
import { listProjects } from "../workspace/projects.ts";

const decodeThread = Schema.decodeUnknownSync(Thread);
const decodeRun = Schema.decodeUnknownSync(Run);
const decodeItem = Schema.decodeUnknownSync(TurnItem);
const decodeRequest = Schema.decodeUnknownSync(RuntimeRequest);
const decodeCheckpoint = Schema.decodeUnknownSync(Checkpoint);
const decodeToolDetail = Schema.decodeUnknownSync(ToolDetail);

interface PayloadRow {
  payload_json: string;
}

const decodeRows = <T>(rows: unknown, decode: (input: unknown) => T): T[] =>
  (rows as PayloadRow[]).map((row) => decode(JSON.parse(row.payload_json)));

export function loadProjection(db: Db, threadId: string): ThreadProjection | null {
  const threadRow = db
    .prepare("SELECT payload_json FROM projection_threads WHERE thread_id = ?")
    .get(threadId) as PayloadRow | undefined;
  if (threadRow === undefined) return null;
  const rows = (sql: string) => db.prepare(sql).all(threadId);
  return {
    thread: decodeThread(JSON.parse(threadRow.payload_json)),
    runs: decodeRows(
      rows("SELECT payload_json FROM projection_runs WHERE thread_id = ? ORDER BY ordinal"),
      decodeRun,
    ),
    turnItems: decodeRows(
      rows(
        "SELECT payload_json FROM projection_turn_items WHERE thread_id = ? ORDER BY ordinal, turn_item_id",
      ),
      decodeItem,
    ),
    runtimeRequests: decodeRows(
      rows(
        "SELECT payload_json FROM projection_runtime_requests WHERE thread_id = ? ORDER BY rowid",
      ),
      decodeRequest,
    ),
    checkpoints: decodeRows(
      rows("SELECT payload_json FROM projection_checkpoints WHERE thread_id = ? ORDER BY rowid"),
      decodeCheckpoint,
    ),
  };
}

export function getRun(db: Db, runId: string): Run | null {
  const row = db.prepare("SELECT payload_json FROM projection_runs WHERE run_id = ?").get(runId) as
    | PayloadRow
    | undefined;
  return row === undefined ? null : decodeRun(JSON.parse(row.payload_json));
}

export function getThread(db: Db, threadId: string): Thread | null {
  const row = db
    .prepare("SELECT payload_json FROM projection_threads WHERE thread_id = ?")
    .get(threadId) as PayloadRow | undefined;
  return row === undefined ? null : decodeThread(JSON.parse(row.payload_json));
}

export function listActiveRuns(db: Db): Run[] {
  return decodeRows(
    db
      .prepare(
        "SELECT payload_json FROM projection_runs WHERE status IN ('starting', 'running', 'waiting') ORDER BY run_id",
      )
      .all(),
    decodeRun,
  );
}

export function listRunItems(db: Db, runId: string): TurnItem[] {
  return decodeRows(
    db
      .prepare("SELECT payload_json FROM projection_turn_items WHERE run_id = ? ORDER BY ordinal")
      .all(runId),
    decodeItem,
  );
}

export function listThreadItems(db: Db, threadId: string): TurnItem[] {
  return decodeRows(
    db
      .prepare(
        "SELECT payload_json FROM projection_turn_items WHERE thread_id = ? ORDER BY ordinal, turn_item_id",
      )
      .all(threadId),
    decodeItem,
  );
}

export function listRunRequests(db: Db, runId: string): RuntimeRequest[] {
  return decodeRows(
    db
      .prepare(
        "SELECT payload_json FROM projection_runtime_requests WHERE run_id = ? ORDER BY rowid",
      )
      .all(runId),
    decodeRequest,
  );
}

export function getRuntimeRequest(db: Db, requestId: string): RuntimeRequest | null {
  const row = db
    .prepare("SELECT payload_json FROM projection_runtime_requests WHERE runtime_request_id = ?")
    .get(requestId) as PayloadRow | undefined;
  return row === undefined ? null : decodeRequest(JSON.parse(row.payload_json));
}

export function getTurnItem(db: Db, itemId: string): TurnItem | null {
  const row = db
    .prepare("SELECT payload_json FROM projection_turn_items WHERE turn_item_id = ?")
    .get(itemId) as PayloadRow | undefined;
  return row === undefined ? null : decodeItem(JSON.parse(row.payload_json));
}

export function putToolDetail(
  db: Db,
  input: { readonly itemId: string; readonly threadId: string; readonly detail: ToolDetail },
): void {
  db.prepare(
    `INSERT INTO tool_details (turn_item_id, thread_id, payload_json) VALUES (?, ?, ?)
     ON CONFLICT(turn_item_id) DO UPDATE SET payload_json = excluded.payload_json`,
  ).run(input.itemId, input.threadId, JSON.stringify(input.detail));
}

export function getToolDetail(db: Db, threadId: string, itemId: string): ToolDetail | null {
  const row = db
    .prepare("SELECT payload_json FROM tool_details WHERE turn_item_id = ? AND thread_id = ?")
    .get(itemId, threadId) as PayloadRow | undefined;
  return row === undefined ? null : decodeToolDetail(JSON.parse(row.payload_json));
}

export function maxTurnItemOrdinal(db: Db, threadId: string): number {
  const row = db
    .prepare("SELECT MAX(ordinal) AS n FROM projection_turn_items WHERE thread_id = ?")
    .get(threadId) as { n: number | null };
  return row.n ?? 0;
}

export function loadShell(db: Db): ShellSnapshot {
  const threads = decodeRows(
    db
      .prepare("SELECT payload_json FROM projection_threads ORDER BY updated_at DESC, thread_id")
      .all(),
    decodeThread,
  );
  return {
    projects: listProjects(db),
    threads: threads.map((thread) => ({ thread, latestRun: latestRun(db, thread.id) })),
  };
}

function latestRun(db: Db, threadId: string): Run | null {
  const row = db
    .prepare(
      "SELECT payload_json FROM projection_runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1",
    )
    .get(threadId) as PayloadRow | undefined;
  return row === undefined ? null : decodeRun(JSON.parse(row.payload_json));
}

function upsertThread(db: Db, thread: Thread, json: string): void {
  db.prepare(
    `INSERT INTO projection_threads (thread_id, project_id, title, updated_at, payload_json)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET
       title = excluded.title, updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
  ).run(thread.id, thread.projectId, thread.title, thread.updatedAt, json);
}

export function applyEvent(db: Db, event: DomainEvent): void {
  const json = JSON.stringify(event.payload);
  switch (event.type) {
    case "thread.deleted":
      // 事件日志里的历史保留(订阅者要靠它收到删除通知);投影和 provider 会话记录清掉
      for (const table of [
        "projection_runtime_requests",
        "projection_turn_items",
        "projection_checkpoints",
        "projection_runs",
        "projection_threads",
        "provider_sessions",
        "tool_details",
      ])
        db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(event.payload.id);
      return;
    case "thread.rewound": {
      // 回退:被丢弃的 run 连同它们的条目、请求、检查点、工具详情一起删掉。agent 的原生会话都记着被丢弃的回合,
      // 全部作废(下一回合开新会话,截断后的对话通过 context handoff 交给它)
      const runIds = event.payload.runIds;
      if (runIds.length > 0) {
        const marks = runIds.map(() => "?").join(", ");
        db.prepare(
          `DELETE FROM tool_details WHERE turn_item_id IN
             (SELECT turn_item_id FROM projection_turn_items WHERE run_id IN (${marks}))`,
        ).run(...runIds);
        for (const table of [
          "projection_runtime_requests",
          "projection_turn_items",
          "projection_checkpoints",
          "projection_runs",
        ])
          db.prepare(`DELETE FROM ${table} WHERE run_id IN (${marks})`).run(...runIds);
      }
      db.prepare("DELETE FROM provider_sessions WHERE thread_id = ?").run(event.threadId);
      upsertThread(db, event.payload.thread, JSON.stringify(event.payload.thread));
      return;
    }
    // thread.agentChanged:各 agent 的会话记录保留,切回时接回原会话,按游标只补发它错过的回合
    case "thread.agentChanged":
    case "thread.created":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.modelChanged":
    case "thread.thinkingLevelChanged":
    case "thread.runtimeModeChanged":
    case "thread.contextWindowChanged":
    case "thread.contextChanged":
    case "thread.titleChanged":
      upsertThread(db, event.payload, json);
      return;
    case "run.created":
    case "run.updated":
      db.prepare(
        `INSERT INTO projection_runs (run_id, thread_id, ordinal, status, payload_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET status = excluded.status, payload_json = excluded.payload_json`,
      ).run(
        event.payload.id,
        event.payload.threadId,
        event.payload.ordinal,
        event.payload.status,
        json,
      );
      return;
    case "turn-item.updated":
      db.prepare(
        `INSERT INTO projection_turn_items
           (turn_item_id, thread_id, run_id, ordinal, type, status, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(turn_item_id) DO UPDATE SET
           status = excluded.status, payload_json = excluded.payload_json`,
      ).run(
        event.payload.id,
        event.payload.threadId,
        event.payload.runId,
        event.payload.ordinal,
        event.payload.type,
        event.payload.status,
        json,
      );
      return;
    case "runtime-request.updated":
      db.prepare(
        `INSERT INTO projection_runtime_requests
           (runtime_request_id, thread_id, run_id, status, payload_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(runtime_request_id) DO UPDATE SET
           status = excluded.status, payload_json = excluded.payload_json`,
      ).run(
        event.payload.id,
        event.payload.threadId,
        event.payload.runId,
        event.payload.status,
        json,
      );
      return;
    case "checkpoint.captured":
      db.prepare(
        `INSERT INTO projection_checkpoints (run_id, thread_id, payload_json) VALUES (?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET payload_json = excluded.payload_json`,
      ).run(event.payload.runId, event.payload.threadId, json);
      return;
  }
}
