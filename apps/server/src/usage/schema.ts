import type { Db } from "../persistence/db.ts";

// 用量统计自己的表。和主线的 SCHEMA 分开放:这里改表不用碰 db.ts 的迁移,`openDatabase` 只调一次 `ensureUsageSchema`。
// 只存原始 token;金额在查询时按价目表估算(`@zulv/usage` 的 `summarizeUsage`),`cost_usd` 只放 agent 自己报的真实费用。
// 记录不随线程、项目删除而删除:统计要保留。
const SCHEMA = `
CREATE TABLE IF NOT EXISTS usage_records (
  run_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  project_id TEXT,
  agent_id TEXT NOT NULL,
  model_id TEXT,
  thinking_level TEXT,
  run_kind TEXT NOT NULL DEFAULT 'message',
  origin TEXT,
  input INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  reasoning INTEGER NOT NULL,
  cost_usd REAL,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_records_time_idx ON usage_records(recorded_at);
CREATE INDEX IF NOT EXISTS usage_records_agent_time_idx ON usage_records(agent_id, recorded_at);
CREATE INDEX IF NOT EXISTS usage_records_project_time_idx ON usage_records(project_id, recorded_at);
`;

export function ensureUsageSchema(db: Db): void {
  db.exec(SCHEMA);
}
