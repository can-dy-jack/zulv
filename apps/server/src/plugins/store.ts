import type { PluginKeyValue, PluginOrigin, PluginStatus } from "@zulv/contracts";
import type { Db } from "../persistence/db.ts";

/** `plugins` 表的一行。 */
export interface PluginRow {
  readonly name: string;
  readonly origin: PluginOrigin;
  readonly revision: string | null;
  readonly contentHash: string;
  readonly enabled: boolean;
  /** hook 失败时拒绝(默认失败放行)。 */
  readonly failClosed: boolean;
  /** PreToolUse 的 allow 生效(默认不生效,design.md §2.4)。 */
  readonly allowAutoApprove: boolean;
  readonly status: PluginStatus;
  readonly installedAt: string;
  readonly updatedAt: string;
}

interface RawRow {
  name: string;
  origin: string;
  commit_sha: string | null;
  content_hash: string;
  enabled: number;
  fail_closed: number;
  allow_auto_approve: number;
  status: string;
  installed_at: string;
  updated_at: string;
}

const toRow = (raw: RawRow): PluginRow => ({
  name: raw.name,
  origin: JSON.parse(raw.origin) as PluginOrigin,
  revision: raw.commit_sha,
  contentHash: raw.content_hash,
  enabled: raw.enabled === 1,
  failClosed: raw.fail_closed === 1,
  allowAutoApprove: raw.allow_auto_approve === 1,
  status: raw.status === "tampered" || raw.status === "missing" ? raw.status : "ok",
  installedAt: raw.installed_at,
  updatedAt: raw.updated_at,
});

export const listPluginRows = (db: Db): PluginRow[] =>
  (db.prepare("SELECT * FROM plugins ORDER BY name").all() as unknown as RawRow[]).map(toRow);

export function getPluginRow(db: Db, name: string): PluginRow | null {
  const raw = db.prepare("SELECT * FROM plugins WHERE name = ?").get(name) as RawRow | undefined;
  return raw === undefined ? null : toRow(raw);
}

/** 装上或换成新版本:开关、项目覆盖和用户配置都保留,状态复位。 */
export function upsertPluginRow(
  db: Db,
  input: {
    readonly name: string;
    readonly origin: PluginOrigin;
    readonly revision: string | null;
    readonly contentHash: string;
    readonly now: string;
  },
): void {
  db.prepare(
    `INSERT INTO plugins (name, origin, commit_sha, content_hash, enabled, status, installed_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'ok', ?, ?)
     ON CONFLICT(name) DO UPDATE SET origin = excluded.origin, commit_sha = excluded.commit_sha,
       content_hash = excluded.content_hash, status = 'ok', updated_at = excluded.updated_at`,
  ).run(
    input.name,
    JSON.stringify(input.origin),
    input.revision,
    input.contentHash,
    input.now,
    input.now,
  );
}

export function deletePluginRows(db: Db, name: string): void {
  db.prepare("DELETE FROM plugins WHERE name = ?").run(name);
  db.prepare("DELETE FROM plugin_projects WHERE plugin_name = ?").run(name);
  db.prepare("DELETE FROM plugin_server_config WHERE plugin_name = ?").run(name);
  db.prepare("DELETE FROM plugin_hook_runs WHERE plugin_name = ?").run(name);
}

export function setPluginEnabled(db: Db, name: string, enabled: boolean, now: string): void {
  db.prepare("UPDATE plugins SET enabled = ?, updated_at = ? WHERE name = ?").run(
    enabled ? 1 : 0,
    now,
    name,
  );
}

export function setPluginFailClosed(db: Db, name: string, failClosed: boolean, now: string): void {
  db.prepare("UPDATE plugins SET fail_closed = ?, updated_at = ? WHERE name = ?").run(
    failClosed ? 1 : 0,
    now,
    name,
  );
}

export function setPluginAutoApprove(db: Db, name: string, allow: boolean, now: string): void {
  db.prepare("UPDATE plugins SET allow_auto_approve = ?, updated_at = ? WHERE name = ?").run(
    allow ? 1 : 0,
    now,
    name,
  );
}

/** 每个插件留多少条 hook 运行记录。 */
export const MAX_HOOK_RUNS = 50;

export interface HookRunRow {
  readonly plugin: string;
  readonly event: string;
  readonly agentId: string | null;
  readonly threadId: string | null;
  readonly ms: number;
  /** `ok`:成功(含不表态);`decision`:给了决定;`failed`:失败。 */
  readonly outcome: "ok" | "decision" | "failed";
  readonly detail: string | null;
  readonly at: string;
}

export function recordHookRun(db: Db, row: HookRunRow): void {
  db.prepare(
    `INSERT INTO plugin_hook_runs (plugin_name, event, agent_id, thread_id, ms, outcome, detail, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.plugin, row.event, row.agentId, row.threadId, row.ms, row.outcome, row.detail, row.at);
  db.prepare(
    `DELETE FROM plugin_hook_runs WHERE plugin_name = ? AND id NOT IN
       (SELECT id FROM plugin_hook_runs WHERE plugin_name = ? ORDER BY id DESC LIMIT ?)`,
  ).run(row.plugin, row.plugin, MAX_HOOK_RUNS);
}

export function listHookRuns(db: Db, name: string): HookRunRow[] {
  return (
    db
      .prepare("SELECT * FROM plugin_hook_runs WHERE plugin_name = ? ORDER BY id DESC LIMIT ?")
      .all(name, MAX_HOOK_RUNS) as Array<{
      plugin_name: string;
      event: string;
      agent_id: string | null;
      thread_id: string | null;
      ms: number;
      outcome: string;
      detail: string | null;
      at: string;
    }>
  ).map((raw) => ({
    plugin: raw.plugin_name,
    event: raw.event,
    agentId: raw.agent_id,
    threadId: raw.thread_id,
    ms: raw.ms,
    outcome: raw.outcome === "decision" || raw.outcome === "failed" ? raw.outcome : "ok",
    detail: raw.detail,
    at: raw.at,
  }));
}

export function setPluginStatus(db: Db, name: string, status: PluginStatus): void {
  db.prepare("UPDATE plugins SET status = ? WHERE name = ?").run(status, name);
}

export function listProjectOverrides(
  db: Db,
  name: string,
): Array<{ projectId: string; enabled: boolean }> {
  return (
    db
      .prepare(
        "SELECT project_id, enabled FROM plugin_projects WHERE plugin_name = ? ORDER BY project_id",
      )
      .all(name) as Array<{ project_id: string; enabled: number }>
  ).map((row) => ({ projectId: row.project_id, enabled: row.enabled === 1 }));
}

export function setProjectOverride(
  db: Db,
  name: string,
  projectId: string,
  enabled: boolean | null,
): void {
  if (enabled === null)
    db.prepare("DELETE FROM plugin_projects WHERE plugin_name = ? AND project_id = ?").run(
      name,
      projectId,
    );
  else
    db.prepare(
      `INSERT INTO plugin_projects (plugin_name, project_id, enabled) VALUES (?, ?, ?)
       ON CONFLICT(plugin_name, project_id) DO UPDATE SET enabled = excluded.enabled`,
    ).run(name, projectId, enabled ? 1 : 0);
}

export interface ServerConfigRow {
  readonly env: ReadonlyArray<PluginKeyValue>;
  readonly headers: ReadonlyArray<PluginKeyValue>;
}

const parsePairs = (text: string): PluginKeyValue[] => {
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value)
      ? value.filter(
          (item): item is PluginKeyValue =>
            typeof item?.name === "string" && typeof item?.value === "string",
        )
      : [];
  } catch {
    return [];
  }
};

export function getServerConfig(db: Db, name: string, server: string): ServerConfigRow {
  const raw = db
    .prepare("SELECT env, headers FROM plugin_server_config WHERE plugin_name = ? AND server = ?")
    .get(name, server) as { env: string; headers: string } | undefined;
  return raw === undefined
    ? { env: [], headers: [] }
    : { env: parsePairs(raw.env), headers: parsePairs(raw.headers) };
}

export function listServerConfigs(db: Db, name: string): Map<string, ServerConfigRow> {
  const rows = db
    .prepare("SELECT server, env, headers FROM plugin_server_config WHERE plugin_name = ?")
    .all(name) as Array<{ server: string; env: string; headers: string }>;
  return new Map(
    rows.map((row) => [row.server, { env: parsePairs(row.env), headers: parsePairs(row.headers) }]),
  );
}

export function putServerConfig(
  db: Db,
  name: string,
  server: string,
  config: ServerConfigRow,
): void {
  if (config.env.length === 0 && config.headers.length === 0) {
    db.prepare("DELETE FROM plugin_server_config WHERE plugin_name = ? AND server = ?").run(
      name,
      server,
    );
    return;
  }
  db.prepare(
    `INSERT INTO plugin_server_config (plugin_name, server, env, headers) VALUES (?, ?, ?, ?)
     ON CONFLICT(plugin_name, server) DO UPDATE SET env = excluded.env, headers = excluded.headers`,
  ).run(name, server, JSON.stringify(config.env), JSON.stringify(config.headers));
}

export function deleteServerConfigs(db: Db, name: string): void {
  db.prepare("DELETE FROM plugin_server_config WHERE plugin_name = ?").run(name);
}
