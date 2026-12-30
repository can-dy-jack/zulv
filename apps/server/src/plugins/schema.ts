import type { Db } from "../persistence/db.ts";

// 插件表。和主线的 SCHEMA 分开放,openDatabase 调用一次 ensurePluginsSchema。
// `allow_auto_approve`(PreToolUse 的 allow 是否生效)和 `required`(不支持 hooks 的 agent 上禁止发消息)
// 是后面阶段用的开关,先占好列。运行记录表 `plugin_hook_runs` 等 hook 运行器上线时再建。
const TABLES = `
CREATE TABLE IF NOT EXISTS plugins (
  name TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  commit_sha TEXT,
  content_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  allow_auto_approve INTEGER NOT NULL DEFAULT 0,
  required INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plugin_projects (
  plugin_name TEXT NOT NULL,
  project_id TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  PRIMARY KEY (plugin_name, project_id)
);
CREATE TABLE IF NOT EXISTS plugin_server_config (
  plugin_name TEXT NOT NULL,
  server TEXT NOT NULL,
  env TEXT NOT NULL DEFAULT '[]',
  headers TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (plugin_name, server)
);
`;

export function ensurePluginsSchema(db: Db): void {
  db.exec(TABLES);
}
