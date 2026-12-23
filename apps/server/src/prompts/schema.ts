import type { Db } from "../persistence/db.ts";

// 全局提示词词库表。和主线的 SCHEMA 分开放，openDatabase 调用一次 ensurePromptsSchema。
const TABLE = `
CREATE TABLE IF NOT EXISTS prompts (
  prompt_id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prompts_sort_idx
  ON prompts(pinned DESC, updated_at DESC);
`;

export function ensurePromptsSchema(db: Db): void {
  db.exec(TABLE);
  // CREATE TABLE IF NOT EXISTS 不会给旧库补列：幂等补齐分组和标签列。
  const columns = db.prepare("PRAGMA table_info(prompts)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "group_name")) {
    db.exec("ALTER TABLE prompts ADD COLUMN group_name TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === "tags")) {
    db.exec("ALTER TABLE prompts ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
  }
  db.exec("CREATE INDEX IF NOT EXISTS prompts_group_idx ON prompts(group_name)");
}
