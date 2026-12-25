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

// 回合用时(`runMetrics.ts`):每个 run 一行,回合结束时写;`reported_cost_usd` 是 agent 自报的会话累计金额在这个回合的差值。
// 上线后才有,不回填。和 `usage_records` 一样不随线程删除。
const METRICS = `
CREATE TABLE IF NOT EXISTS run_metrics (
  run_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_kind TEXT NOT NULL DEFAULT 'message',
  origin TEXT,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  first_output_ms INTEGER,
  duration_ms INTEGER NOT NULL,
  model_ms INTEGER NOT NULL,
  tool_ms INTEGER NOT NULL,
  wait_ms INTEGER NOT NULL,
  tool_calls INTEGER NOT NULL,
  reported_cost_usd REAL,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS run_metrics_thread_idx ON run_metrics(thread_id);
`;

// 上下文构成(`contextInspect.ts`,Claude / omp 的 `/context`):每个线程只留最近一次探测的结果。
// 探测要开着的会话,服务端重启或会话关掉后就探不了了,所以落库,下次打开对话照样能看(界面写着是什么时候测的)。
// 是线程自己的状态:随线程删除(projection.ts 的 thread.deleted)。
const BREAKDOWNS = `
CREATE TABLE IF NOT EXISTS context_breakdowns (
  thread_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  state_key TEXT NOT NULL,
  data_json TEXT NOT NULL,
  measured_at INTEGER NOT NULL
);
`;

// 回合用掉的点数(`credits.ts`,Kiro、Qoder 的 credits 这类 agent 自己的计费单位):每个 run 每种单位一行,
// 一个回合报好几次就累加。和 `usage_records` 一样不随线程删除。`provider` 是预设 id(按它查每点价格),
// `model_id` 是这个回合用的模型(Kiro 的 `auto` 也是一个),空串 = 不知道;`project_id` 写入时从线程补。
const CREDITS = `
CREATE TABLE IF NOT EXISTS run_credits (
  run_id TEXT NOT NULL,
  unit TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  unit_plural TEXT,
  amount REAL NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, unit)
);
CREATE INDEX IF NOT EXISTS run_credits_thread_idx ON run_credits(thread_id);
CREATE INDEX IF NOT EXISTS run_credits_time_idx ON run_credits(recorded_at);
`;
// 只报会话累计点数的 agent(Qoder)每个会话最近一次报的累计(`credits.ts` 的 `recordSessionCredits`),
// 下一次报来时做差得出这一回合用掉的。按 (agent, provider 会话 id, 单位) 一行;接回会话(服务端重启后)
// 也能接着算。很小,不随线程删除。
const CREDIT_SESSIONS = `
CREATE TABLE IF NOT EXISTS credit_session_totals (
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  unit TEXT NOT NULL,
  total REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, session_id, unit)
);
`;
/** 第一版的表没有 provider / model / project:补列,老行的 provider 先当成 agent id。 */
const CREDIT_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["provider", "TEXT NOT NULL DEFAULT ''"],
  ["model_id", "TEXT NOT NULL DEFAULT ''"],
  ["project_id", "TEXT"],
  ["run_kind", "TEXT NOT NULL DEFAULT 'message'"],
];
function addCreditColumns(db: Db): void {
  const present = new Set(
    (db.prepare("PRAGMA table_info(run_credits)").all() as unknown as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  for (const [name, type] of CREDIT_COLUMNS)
    if (!present.has(name)) db.exec(`ALTER TABLE run_credits ADD COLUMN ${name} ${type}`);
  db.exec("UPDATE run_credits SET provider = agent_id WHERE provider = ''");
}

const INDEXES = `
CREATE INDEX IF NOT EXISTS usage_records_time_idx ON usage_records(recorded_at);
CREATE INDEX IF NOT EXISTS usage_records_thread_idx ON usage_records(thread_id);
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
  db.exec(METRICS);
  db.exec(BREAKDOWNS);
  db.exec(CREDITS);
  addCreditColumns(db);
  db.exec(CREDIT_SESSIONS);
}
