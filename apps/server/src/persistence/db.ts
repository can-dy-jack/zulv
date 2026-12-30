import { DatabaseSync } from "node:sqlite";
import { ensurePromptsSchema } from "../prompts/schema.ts";
import { ensurePluginsSchema } from "../plugins/schema.ts";
import { ensureUsageSchema } from "../usage/schema.ts";

export type Db = DatabaseSync;

export const SCHEMA_VERSION = "1";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS projects (
  project_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  is_git INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  -- 移除项目只打标记(见 workspace/projectRemoval.ts):删线程的善后还要靠它找到仓库
  removed_at TEXT
);

-- 每个项目的服务端设置(worktree 创建后命令、默认工作区模式);没有行就用默认值。只有 admin 能改。
CREATE TABLE IF NOT EXISTS project_settings (
  project_id TEXT PRIMARY KEY,
  worktree_setup TEXT NOT NULL DEFAULT '',
  default_thread_mode TEXT NOT NULL DEFAULT 'local',
  icon_path TEXT NOT NULL DEFAULT '',
  worktree_copy TEXT NOT NULL DEFAULT '',
  worktree_teardown TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  command_id TEXT,
  thread_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_thread_sequence_idx ON events(thread_id, sequence);

CREATE TABLE IF NOT EXISTS command_receipts (
  command_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  command_type TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  result_sequence INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected')),
  error TEXT
);

CREATE TABLE IF NOT EXISTS effect_outbox (
  effect_id TEXT PRIMARY KEY,
  command_id TEXT,
  thread_id TEXT NOT NULL,
  effect_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS effect_outbox_claim_idx ON effect_outbox(status, available_at, created_at);

-- 自定义 agent(内置预设在代码里)。command_json 是已切分的参数数组。
CREATE TABLE IF NOT EXISTS agents (
  agent_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('acp', 'pi')),
  command_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 每个 agent 的模型:fetched 是上次手动读取到的完整清单;对话里可选的是清单去掉 hidden、加上 custom(手动添加的)。
CREATE TABLE IF NOT EXISTS agent_models (
  agent_id TEXT PRIMARY KEY,
  fetched_json TEXT,
  fetched_at TEXT,
  hidden_json TEXT NOT NULL DEFAULT '[]',
  custom_json TEXT NOT NULL DEFAULT '[]',
  favorites_json TEXT NOT NULL DEFAULT '[]',
  order_json TEXT NOT NULL DEFAULT '[]'
);

-- 随消息发出的图片附件的元数据(本体在磁盘上);thread_id 在第一次随消息发出时才记下。
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  thread_id TEXT
);
CREATE INDEX IF NOT EXISTS attachments_thread_idx ON attachments(thread_id);

-- 内置和自定义 agent 共用的开关;没有行就是开着。
CREATE TABLE IF NOT EXISTS agent_settings (
  agent_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1
);

-- 内置预设手动升级后的安装规格快照(高于代码写死的默认版本时生效;移除安装时删掉)。
CREATE TABLE IF NOT EXISTS agent_installs (
  install_key TEXT PRIMARY KEY,
  spec_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 各 agent 在各项目里的斜杠命令(整份,已清理),updated_at 是读到的时间:输入框的 / 列表用,只是缓存,过期了重读。
CREATE TABLE IF NOT EXISTS agent_commands (
  agent_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  commands_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, project_id)
);

CREATE TABLE IF NOT EXISTS provider_sessions (
  thread_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  synced_run_ordinal INTEGER NOT NULL DEFAULT 0,
  branch_json TEXT,
  PRIMARY KEY (thread_id, provider)
);

-- 原生分支的锚点(providerSessions.ts):会话里每个回合的提示词在哪(anchor 还没报上来是 NULL),
-- 和这个回合开始前会话看过到第几个 run。只记当前会话这一脉的。
CREATE TABLE IF NOT EXISTS provider_run_anchors (
  thread_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  run_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  synced_before INTEGER NOT NULL,
  anchor TEXT,
  PRIMARY KEY (thread_id, provider, run_id)
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  session_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS auth_pairings (
  code_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
  updated_at TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projection_runs (
  run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  status TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS projection_runs_thread_ordinal_idx ON projection_runs(thread_id, ordinal);
CREATE TABLE IF NOT EXISTS projection_turn_items (
  turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS projection_turn_items_thread_ordinal_idx ON projection_turn_items(thread_id, ordinal);
CREATE TABLE IF NOT EXISTS projection_runtime_requests (
  runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT NOT NULL,
  status TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projection_checkpoints (
  run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, payload_json TEXT NOT NULL
);
-- 工具调用的详情(命令、输出、diff):可能很大,不进事件日志、不随条目推送,界面展开时按需取
CREATE TABLE IF NOT EXISTS tool_details (
  turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tool_details_thread_idx ON tool_details(thread_id);
`;

export function openDatabase(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  // CREATE TABLE IF NOT EXISTS 不会给已有的表补列
  const columns = db.prepare("PRAGMA table_info(project_settings)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "icon_path"))
    db.exec("ALTER TABLE project_settings ADD COLUMN icon_path TEXT NOT NULL DEFAULT ''");
  for (const column of ["worktree_copy", "worktree_teardown"])
    if (!columns.some((existing) => existing.name === column))
      db.exec(`ALTER TABLE project_settings ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  const projectColumns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
  if (!projectColumns.some((column) => column.name === "removed_at"))
    db.exec("ALTER TABLE projects ADD COLUMN removed_at TEXT");
  migrateAgentModels(db);
  migrateAgentInstances(db);
  migrateProviderSessions(db);
  ensureUsageSchema(db);
  ensurePromptsSchema(db);
  ensurePluginsSchema(db);
  keepBuiltinAgentsInUse(db);
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)").run(
    SCHEMA_VERSION,
  );
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('pruned_through', '0')").run();
  return db;
}

/**
 * Provider 实例:agents 表加来源、基于的预设/registry agent、安装快照和环境变量;
 * agent_settings 加内置默认槽的环境变量。旧的自定义 agent 都是 `command`。
 */
function migrateAgentInstances(db: Db): void {
  const add = (table: string, column: string, ddl: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((entry) => entry.name === column))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  add("agents", "source", "TEXT NOT NULL DEFAULT 'command'");
  add("agents", "base", "TEXT");
  add("agents", "install_json", "TEXT");
  add("agents", "env_json", "TEXT NOT NULL DEFAULT '{}'");
  add("agents", "profile_json", "TEXT");
  add("agents", "color", "TEXT");
  add("agents", "icon", "TEXT");
  add("agent_settings", "env_json", "TEXT NOT NULL DEFAULT '{}'");
  add("agent_settings", "profile_json", "TEXT");
  add("agent_settings", "color", "TEXT");
  add("agent_settings", "icon", "TEXT");
}

/**
 * provider_sessions 加游标 `synced_run_ordinal`(该会话已经看过到第几个 run)。
 * 旧会话回填成线程最大的 run ordinal:它们一直在被使用,不能因为没有游标,
 * 重启后接回时被当成什么都没看过而收到整段历史。
 */
function migrateProviderSessions(db: Db): void {
  const columns = db.prepare("PRAGMA table_info(provider_sessions)").all() as { name: string }[];
  // 待做的原生分支(回退 / 分支到新对话之后,下次开会话时在原会话上截断或复制)
  if (!columns.some((column) => column.name === "branch_json"))
    db.exec("ALTER TABLE provider_sessions ADD COLUMN branch_json TEXT");
  if (columns.some((column) => column.name === "synced_run_ordinal")) return;
  tx(db, () => {
    db.exec(
      "ALTER TABLE provider_sessions ADD COLUMN synced_run_ordinal INTEGER NOT NULL DEFAULT 0",
    );
    db.exec(
      `UPDATE provider_sessions SET synced_run_ordinal = COALESCE(
         (SELECT MAX(ordinal) FROM projection_runs WHERE projection_runs.thread_id = provider_sessions.thread_id), 0)`,
    );
  });
}

/**
 * 旧库的 agent_models 只有 selected_json(白名单:勾了才显示)。改成黑名单:
 * 清单里没勾的记为隐藏,不在清单里的(手填的)记为手动添加。
 */
function migrateAgentModels(db: Db): void {
  const columns = db.prepare("PRAGMA table_info(agent_models)").all() as { name: string }[];
  const has = (name: string) => columns.some((column) => column.name === name);
  // 用过之后学到的每个模型的能力(现在只有思考强度):{ [modelId]: { thinkingLevels } }
  if (!has("learned_json"))
    db.exec("ALTER TABLE agent_models ADD COLUMN learned_json TEXT NOT NULL DEFAULT '{}'");
  // 用过之后学到的计划模式支持情况(agent 级):native / none,还不知道是 NULL
  if (!has("plan_mode")) db.exec("ALTER TABLE agent_models ADD COLUMN plan_mode TEXT");
  // 用过之后学到的 smart-approve 原生模式支持情况(agent 级):true / false,还不知道是 NULL
  if (!has("smart_approve")) db.exec("ALTER TABLE agent_models ADD COLUMN smart_approve TEXT");
  // 用户给这个 Provider 设的套餐(按套餐标出用不了的模型),没设是 NULL
  if (!has("account_plan")) db.exec("ALTER TABLE agent_models ADD COLUMN account_plan TEXT");
  if (has("hidden_json")) {
    if (!has("order_json"))
      db.exec("ALTER TABLE agent_models ADD COLUMN order_json TEXT NOT NULL DEFAULT '[]'");
    return;
  }
  tx(db, () => {
    for (const name of ["hidden_json", "custom_json", "favorites_json", "order_json"])
      db.exec(`ALTER TABLE agent_models ADD COLUMN ${name} TEXT NOT NULL DEFAULT '[]'`);
    if (!has("selected_json")) return;
    const rows = db
      .prepare("SELECT agent_id, fetched_json, selected_json FROM agent_models")
      .all() as { agent_id: string; fetched_json: string | null; selected_json: string }[];
    for (const row of rows) {
      const selected = JSON.parse(row.selected_json) as { id: string; name: string }[];
      const reported =
        row.fetched_json === null
          ? []
          : (JSON.parse(row.fetched_json) as { models: { id: string }[] }).models;
      const selectedIds = new Set(selected.map((model) => model.id));
      const reportedIds = new Set(reported.map((model) => model.id));
      db.prepare("UPDATE agent_models SET hidden_json = ?, custom_json = ? WHERE agent_id = ?").run(
        JSON.stringify(reported.filter((model) => !selectedIds.has(model.id)).map((m) => m.id)),
        JSON.stringify(selected.filter((model) => !reportedIds.has(model.id))),
        row.agent_id,
      );
    }
  });
}

/**
 * 内置 agent 原来默认全开,后来改成默认只开一部分(见 agents.ts 的 `enabledByDefault`)。
 * 升级时一次性把线程或会话正在用的其余内置 agent 记成明确开着,免得它们的对话突然发不出消息。
 */
function keepBuiltinAgentsInUse(db: Db): void {
  const marker = "agent_defaults_v2";
  if (db.prepare("SELECT 1 FROM meta WHERE key = ?").get(marker) !== undefined) return;
  const nowOff = new Set(["omp", "opencode", "gemini"]);
  tx(db, () => {
    const used = db
      .prepare(
        `SELECT json_extract(payload_json, '$.agentId') AS id FROM projection_threads
         UNION SELECT provider AS id FROM provider_sessions`,
      )
      .all() as { id: unknown }[];
    for (const { id } of used)
      if (typeof id === "string" && nowOff.has(id))
        db.prepare("INSERT OR IGNORE INTO agent_settings (agent_id, enabled) VALUES (?, 1)").run(
          id,
        );
    db.prepare("INSERT INTO meta (key, value) VALUES (?, '1')").run(marker);
  });
}

/** BEGIN IMMEDIATE:先读后写时能避免 busy_timeout 救不了的升级冲突。 */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const nowIso = (): string => new Date().toISOString();
