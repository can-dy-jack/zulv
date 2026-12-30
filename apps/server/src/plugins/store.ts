import type { PluginKeyValue, PluginOrigin, PluginStatus } from "@zulv/contracts";
import type { Db } from "../persistence/db.ts";

/** `plugins` 表的一行。 */
export interface PluginRow {
  readonly name: string;
  readonly origin: PluginOrigin;
  readonly revision: string | null;
  readonly contentHash: string;
  readonly enabled: boolean;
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
}

export function setPluginEnabled(db: Db, name: string, enabled: boolean, now: string): void {
  db.prepare("UPDATE plugins SET enabled = ?, updated_at = ? WHERE name = ?").run(
    enabled ? 1 : 0,
    now,
    name,
  );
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
