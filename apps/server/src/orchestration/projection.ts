import {
  Checkpoint,
  isActiveRunStatus,
  isCompactRun,
  MAX_USED_AGENTS,
  Run,
  RUN_DIGEST_LEAD_MAX,
  RUN_DIGEST_REPLY_MAX,
  RuntimeRequest,
  Thread,
  ToolDetail,
  TurnItem,
  type DomainEvent,
  type RunDigest,
  type ShellSnapshot,
  type ThreadProjection,
} from "@zulv/contracts";
import * as Schema from "effect/Schema";
import type { Db } from "../persistence/db.ts";
import { rewindProviderSessions } from "../provider/providerSessions.ts";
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

/** 快照带的条目大约这么多字符(payload_json 的长度);更早的 run 只发摘要(长对话分页)。 */
export const SNAPSHOT_ITEMS_BUDGET = 200_000;
/** `getThreadItems` 一次最多返回这么多字符(至少一个 run)。 */
export const HISTORY_PAGE_BUDGET = 200_000;

interface RunSize {
  readonly run_id: string;
  readonly first: number;
  readonly size: number;
}

/**
 * 给客户端的快照(长对话分页):runs、请求、检查点是全的,条目只带最近的几个 run——从末尾往前累计到
 * `budget`,进行中的 run 一定带上,开头不停在压缩 run 上。同一个 run 的条目 ordinal 连续,所以截断点落在
 * run 边界上,用 `ordinal >=` 一次查出。更早的 run 给摘要(目录用),正文在 SQL 里截断,不解析整段条目。
 * 服务端自己用的状态仍然走 `loadProjection`。
 */
export function loadThreadSnapshot(
  db: Db,
  threadId: string,
  budget = SNAPSHOT_ITEMS_BUDGET,
): { projection: ThreadProjection; olderRuns: RunDigest[] } | null {
  const threadRow = db
    .prepare("SELECT payload_json FROM projection_threads WHERE thread_id = ?")
    .get(threadId) as PayloadRow | undefined;
  if (threadRow === undefined) return null;
  const rows = (sql: string, ...params: Array<string | number>) =>
    db.prepare(sql).all(threadId, ...params);
  const runs = decodeRows(
    rows("SELECT payload_json FROM projection_runs WHERE thread_id = ? ORDER BY ordinal"),
    decodeRun,
  );
  const runById = new Map(runs.map((run) => [run.id, run]));
  const sizes = rows(
    `SELECT run_id, MIN(ordinal) AS first, SUM(length(payload_json)) AS size
     FROM projection_turn_items WHERE thread_id = ? GROUP BY run_id ORDER BY first`,
  ) as unknown as RunSize[];
  let cut = sizes.length;
  let total = 0;
  while (cut > 0) {
    const previous = sizes[cut - 1]!;
    const run = runById.get(previous.run_id);
    const active = run !== undefined && isActiveRunStatus(run.status);
    if (cut < sizes.length && total >= budget && !active) break;
    total += previous.size;
    cut -= 1;
  }
  // 不从压缩 run 开头:目录和时间线都按用户消息分轮,开头的压缩条目没有着落
  while (cut > 0 && cut < sizes.length) {
    const run = runById.get(sizes[cut]!.run_id);
    if (run === undefined || !isCompactRun(run)) break;
    cut -= 1;
  }
  const from = cut < sizes.length ? sizes[cut]!.first : Number.MAX_SAFE_INTEGER;
  const older = sizes.slice(0, cut);
  return {
    projection: {
      thread: decodeThread(JSON.parse(threadRow.payload_json)),
      runs,
      turnItems: decodeRows(
        rows(
          "SELECT payload_json FROM projection_turn_items WHERE thread_id = ? AND ordinal >= ? ORDER BY ordinal, turn_item_id",
          from,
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
    },
    olderRuns: older.length === 0 ? [] : runDigests(db, threadId, from, older, runById),
  };
}

function runDigests(
  db: Db,
  threadId: string,
  before: number,
  older: ReadonlyArray<RunSize>,
  runById: ReadonlyMap<string, Run>,
): RunDigest[] {
  const leads = new Map<string, TurnItem>();
  const leadIds = new Set(older.map((size) => runById.get(size.run_id)?.userItemId));
  const leadRows = db
    .prepare(
      `SELECT turn_item_id,
         json_set(payload_json, '$.text', substr(json_extract(payload_json, '$.text'), 1, ?)) AS payload_json
       FROM projection_turn_items
       WHERE thread_id = ? AND ordinal < ? AND type IN ('user_message', 'compaction')`,
    )
    .all(RUN_DIGEST_LEAD_MAX, threadId, before) as unknown as Array<
    PayloadRow & { turn_item_id: string }
  >;
  for (const row of leadRows)
    if (leadIds.has(row.turn_item_id)) {
      const item = decodeItem(JSON.parse(row.payload_json));
      leads.set(item.runId, item);
    }
  const replies = new Map<string, string>();
  const replyRows = db
    .prepare(
      `SELECT run_id, substr(json_extract(payload_json, '$.text'), 1, ?) AS reply
       FROM projection_turn_items
       WHERE thread_id = ? AND ordinal < ? AND type = 'assistant_message'
         AND trim(json_extract(payload_json, '$.text')) <> ''
       ORDER BY ordinal, turn_item_id`,
    )
    .all(RUN_DIGEST_REPLY_MAX, threadId, before) as Array<{ run_id: string; reply: string }>;
  for (const row of replyRows) replies.set(row.run_id, row.reply);
  return older.map((size) => ({
    runId: size.run_id,
    lead: leads.get(size.run_id) ?? null,
    reply: replies.get(size.run_id) ?? "",
  }));
}

/**
 * 按 run 取线程的条目(`getThreadItems`):按 `runIds` 的顺序累计到 `budget` 为止(至少一个 run),
 * 不属于这个线程、没有条目的 run 跳过。返回的条目按时间线顺序,`runIds` 是实际取到的。
 */
export function loadRunItems(
  db: Db,
  threadId: string,
  runIds: ReadonlyArray<string>,
  budget = HISTORY_PAGE_BUDGET,
): { items: TurnItem[]; runIds: string[] } {
  const unique = [...new Set(runIds)];
  if (unique.length === 0) return { items: [], runIds: [] };
  const marks = unique.map(() => "?").join(", ");
  const sizes = new Map(
    (
      db
        .prepare(
          `SELECT run_id, SUM(length(payload_json)) AS size FROM projection_turn_items
           WHERE thread_id = ? AND run_id IN (${marks}) GROUP BY run_id`,
        )
        .all(threadId, ...unique) as Array<{ run_id: string; size: number }>
    ).map((row) => [row.run_id, row.size]),
  );
  const picked: string[] = [];
  let total = 0;
  for (const runId of unique) {
    const size = sizes.get(runId);
    if (size === undefined) continue;
    if (picked.length > 0 && total + size > budget) break;
    picked.push(runId);
    total += size;
  }
  if (picked.length === 0) return { items: [], runIds: [] };
  const items = decodeRows(
    db
      .prepare(
        `SELECT payload_json FROM projection_turn_items
         WHERE thread_id = ? AND run_id IN (${picked.map(() => "?").join(", ")})
         ORDER BY ordinal, turn_item_id`,
      )
      .all(threadId, ...picked),
    decodeItem,
  );
  return { items, runIds: picked };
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

export function listThreadRuns(db: Db, threadId: string): Run[] {
  return decodeRows(
    db
      .prepare("SELECT payload_json FROM projection_runs WHERE thread_id = ? ORDER BY ordinal")
      .all(threadId),
    decodeRun,
  );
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

/** 还在等插话结果的排队 run(重启后它们的插话副作用已经作废)。 */
export function listSteeringRuns(db: Db): Run[] {
  return decodeRows(
    db
      .prepare(
        "SELECT payload_json FROM projection_runs WHERE status = 'queued' AND json_extract(payload_json, '$.steering') = 1 ORDER BY run_id",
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
  const usedByThread = usedAgentsByThread(db);
  return {
    projects: listProjects(db),
    threads: threads.map((thread) => {
      const usedAgentIds = usedByThread.get(thread.id);
      return {
        thread,
        latestRun: latestRun(db, thread.id),
        ...(usedAgentIds === undefined || usedAgentIds.length === 0 ? {} : { usedAgentIds }),
      };
    }),
  };
}

/** 每个线程里真正跑过回合的 agent(去重,最早的在前、最近用的在后,最多 MAX_USED_AGENTS 个),与 recordUsedAgent 一致。 */
function usedAgentsByThread(db: Db): Map<string, string[]> {
  const rows = db
    .prepare(
      `SELECT thread_id, json_extract(payload_json, '$.agentId') AS agent_id
       FROM projection_runs
       WHERE status NOT IN ('queued', 'cancelled')
         AND json_extract(payload_json, '$.agentId') IS NOT NULL
         AND COALESCE(json_extract(payload_json, '$.kind'), '') != 'compact'
       ORDER BY thread_id, ordinal ASC`,
    )
    .all() as { thread_id: string; agent_id: string }[];
  const byThread = new Map<string, string[]>();
  for (const row of rows) {
    let list = byThread.get(row.thread_id);
    if (list === undefined) {
      list = [];
      byThread.set(row.thread_id, list);
    }
    if (list.at(-1) === row.agent_id) continue;
    const at = list.indexOf(row.agent_id);
    if (at !== -1) list.splice(at, 1);
    list.push(row.agent_id);
  }
  for (const [threadId, list] of byThread) {
    if (list.length > MAX_USED_AGENTS) byThread.set(threadId, list.slice(-MAX_USED_AGENTS));
  }
  return byThread;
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
        "provider_run_anchors",
        "tool_details",
        "context_breakdowns",
      ])
        db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(event.payload.id);
      return;
    case "thread.rewound": {
      // 回退:被丢弃的 run 连同它们的条目、请求、检查点、工具详情一起删掉。看过被丢弃回合的原生会话:
      // 能原生分支的记下截到哪(下次开会话时截),其余作废(下一回合开新会话,截断后的对话走 context handoff)。
      // 要在 run 删掉之前算:要看各 agent 跑过哪些回合
      const runIds = event.payload.runIds;
      if (runIds.length > 0) {
        const marks = runIds.map(() => "?").join(", ");
        const from = db
          .prepare(`SELECT MIN(ordinal) AS ordinal FROM projection_runs WHERE run_id IN (${marks})`)
          .get(...runIds) as { ordinal: number | null } | undefined;
        if (from?.ordinal != null) rewindProviderSessions(db, event.threadId, from.ordinal);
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
    case "thread.ultracodeChanged":
    case "thread.runtimeModeChanged":
    case "thread.planModeChanged":
    case "thread.contextWindowChanged":
    case "thread.speedChanged":
    case "thread.contextChanged":
    case "thread.promptSuggestionChanged":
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
