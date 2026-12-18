import type { Db } from "../persistence/db.ts";

// 用量统计自己的表。和主线的 SCHEMA 分开放:这里改表不用碰 db.ts 的迁移,`openDatabase` 只调一次 `ensureUsageSchema`。
// 只存原始 token;金额在查询时按价目表估算(`@zulv/usage` 的 `summarizeUsage`),`cost_usd` 只放 agent 自己报的真实费用。
// 记录不随线程、项目删除而删除:统计要保留。
// 一个 run 按模型拆成多行(Claude 的子 agent 可能用别的模型):主键是 (run_id, model_id),`model_id` 为空串 = 没记到模型。
const TABLE = `
CREATE TABLE IF NOT EXISTS usage_records (
  run_id TEXT NOT NULL,
  model_id TEXT NOT NULL DEFAULT '',
  thread_id TEXT NOT NULL,
  project_id TEXT,
  agent_id TEXT NOT NULL,
  thinking_level TEXT,
  run_kind TEXT NOT NULL DEFAULT 'message',
  origin TEXT,
  input INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  reasoning INTEGER NOT NULL,
  cost_usd REAL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, model_id)
);
`;

const INDEXES = `
CREATE INDEX IF NOT EXISTS usage_records_time_idx ON usage_records(recorded_at);
CREATE INDEX IF NOT EXISTS usage_records_agent_time_idx ON usage_records(agent_id, recorded_at);
CREATE INDEX IF NOT EXISTS usage_records_project_time_idx ON usage_records(project_id, recorded_at);
`;

const COLUMNS =
  "run_id, model_id, thread_id, project_id, agent_id, thinking_level, run_kind, origin, input, cache_read, cache_write, output, reasoning, cost_usd, recorded_at";

/** 第一版的表主键只有 `run_id`、`model_id` 可空:换成新表结构并把旧行带过去(空模型变成空串)。 */
function migrateSingleModelRows(db: Db): void {
  const key = (
    db.prepare("PRAGMA table_info(usage_records)").all() as unknown as Array<{
      name: string;
      pk: number;
    }>
  )
    .filter((column) => column.pk > 0)
    .map((column) => column.name);
  if (key.length === 0 || key.includes("model_id")) return;
  db.exec("BEGIN");
  try {
    db.exec(`
      DROP INDEX IF EXISTS usage_records_time_idx;
      DROP INDEX IF EXISTS usage_records_agent_time_idx;
      DROP INDEX IF EXISTS usage_records_project_time_idx;
      ALTER TABLE usage_records RENAME TO usage_records_v1;
      ${TABLE}
      INSERT INTO usage_records (${COLUMNS})
        SELECT run_id, COALESCE(model_id, ''), thread_id, project_id, agent_id, thinking_level, run_kind, origin,
               input, cache_read, cache_write, output, reasoning, cost_usd, recorded_at
        FROM usage_records_v1;
      DROP TABLE usage_records_v1;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function ensureUsageSchema(db: Db): void {
  db.exec(TABLE);
  migrateSingleModelRows(db);
  db.exec(INDEXES);
}
