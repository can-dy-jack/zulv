import { execFile } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { BackupResult, RestoreSummary } from "@zulv/contracts";
import { RpcError } from "../errors.ts";
import { ref } from "../messages.ts";
import { openDatabase, SCHEMA_VERSION, tx, type Db } from "../persistence/db.ts";
import { expandHome } from "../workspace/directories.ts";

// 备份是一个 tar.gz:manifest.json、zulv.sqlite、attachments/。密钥不进备份(见 scrub)。
// 恢复分两步:先解开、核对、放进 `<home>/restore-pending/`;下次启动服务端、打开数据库之前换上。

const FORMAT = "zulv-backup";
const FORMAT_VERSION = 1;
const PENDING = "restore-pending";
const DATABASE = "zulv.sqlite";
const MANIFEST = "manifest.json";
const ATTACHMENTS = "attachments";
const TAR_TIMEOUT_MS = 10 * 60 * 1000;

interface Manifest {
  readonly format: string;
  readonly version: number;
  readonly createdAt: string;
  readonly threads?: number;
}

const execFileAsync = promisify(execFile);

/** 附件保留原文件名,tar 在 C 语言环境下处理不了中文名。 */
const tar = async (args: ReadonlyArray<string>, cwd: string): Promise<string> => {
  const { stdout } = await execFileAsync("tar", [...args], {
    cwd,
    timeout: TAR_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" },
  });
  return stdout;
};

const stamp = (at: Date): string => {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
};

export const defaultBackupDirectory = (home = homedir()): string => {
  const downloads = join(home, "Downloads");
  return existsSync(downloads) ? downloads : home;
};

/** 去掉网址里的用户名和令牌(`https://user:token@host/…`)。 */
function withoutUserInfo(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.username === "" && parsed.password === "") return url;
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * 从一份数据库副本里拿掉不该带走的东西:访问令牌和已配对设备、Provider 环境变量、插件里用户补的密钥和
 * hook 输出;以及换个时间、换台电脑就不对的状态:待执行的副作用、agent 原生会话(恢复后开新会话、
 * 交接历史)、排队中的消息(不能一恢复就自己发出去)。
 */
function scrub(db: Db): void {
  db.exec("PRAGMA secure_delete = ON");
  tx(db, () => {
    db.exec("DELETE FROM meta WHERE key = 'auth_token'");
    for (const table of [
      "auth_sessions",
      "auth_pairings",
      "effect_outbox",
      "provider_sessions",
      "provider_run_anchors",
      "plugin_server_config",
      "plugin_hook_runs",
    ])
      db.exec(`DELETE FROM ${table}`);
    db.exec("UPDATE agents SET env_json = '{}'");
    db.exec("UPDATE agent_settings SET env_json = '{}'");
    const plugins = db.prepare("SELECT name, origin FROM plugins").all() as {
      name: string;
      origin: string;
    }[];
    for (const { name, origin } of plugins) {
      const value = JSON.parse(origin) as { url?: string };
      if (value.url === undefined) continue;
      db.prepare("UPDATE plugins SET origin = ? WHERE name = ?").run(
        JSON.stringify({ ...value, url: withoutUserInfo(value.url) }),
        name,
      );
    }
    db.prepare(
      `UPDATE projection_runs SET status = 'cancelled',
         payload_json = json_set(payload_json, '$.status', 'cancelled', '$.completedAt', ?)
       WHERE status = 'queued'`,
    ).run(new Date().toISOString());
  });
  // 删掉的行还留在空页里:重写整个文件
  db.exec("VACUUM");
}

export interface ExportOptions {
  readonly db: Db;
  readonly home: string;
  readonly attachmentsRoot: string;
  readonly directory: string;
  readonly now?: Date;
}

export async function exportBackup(options: ExportOptions): Promise<BackupResult> {
  const directory = expandHome(options.directory.trim());
  if (!isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory())
    throw new RpcError("rejected", ref("storage.badDirectory", { path: options.directory }));
  const now = options.now ?? new Date();
  const name = `${FORMAT}-${stamp(now)}.tar.gz`;
  const partial = `${name}.partial`;
  // 剔除密钥前的副本放在数据目录里,不放公共的临时目录
  const staging = mkdtempSync(join(options.home, "backup-staging-"));
  try {
    const copy = join(staging, DATABASE);
    options.db.prepare("VACUUM INTO ?").run(copy);
    const db = new DatabaseSync(copy);
    try {
      scrub(db);
    } finally {
      db.close();
    }
    const attachments = join(staging, ATTACHMENTS);
    mkdirSync(attachments);
    if (existsSync(options.attachmentsRoot))
      cpSync(options.attachmentsRoot, attachments, {
        recursive: true,
        filter: (source) => basename(source) !== ".partial",
      });
    const manifest: Manifest = {
      format: FORMAT,
      version: FORMAT_VERSION,
      createdAt: now.toISOString(),
    };
    writeFileSync(join(staging, MANIFEST), JSON.stringify(manifest));
    // 在目标目录里用相对名:Windows 上带盘符的 -f 参数会被某些 tar 当成远程主机
    await tar(["-czf", partial, "-C", staging, MANIFEST, DATABASE, ATTACHMENTS], directory);
    const path = join(directory, name);
    chmodSync(join(directory, partial), 0o600);
    renameSync(join(directory, partial), path);
    return { path, bytes: statSync(path).size };
  } catch (error) {
    rmSync(join(directory, partial), { force: true });
    if (error instanceof RpcError) throw error;
    throw new RpcError(
      "rejected",
      ref("storage.backupFailed", {
        detail: error instanceof Error ? error.message : String(error),
      }),
    );
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

const invalid = (detail: string) =>
  new RpcError("rejected", ref("storage.invalidBackup", { detail }));

/** 解压前看清单:只认我们打的那几样,不认链接和跳出目录的路径。 */
async function checkEntries(file: string, cwd: string): Promise<void> {
  const names = (await tar(["-tzf", file], cwd)).split("\n").filter((line) => line !== "");
  for (const name of names) {
    const known = name === MANIFEST || name === DATABASE || name.startsWith(`${ATTACHMENTS}/`);
    if (!known || name.split("/").includes("..")) throw invalid(`unexpected entry ${name}`);
  }
  const verbose = (await tar(["-tvzf", file], cwd)).split("\n").filter((line) => line !== "");
  if (verbose.some((line) => !/^[-d]/.test(line) || line.includes(" link to ")))
    throw invalid("it contains links or special files");
}

function checkDatabase(path: string): void {
  const db = new DatabaseSync(path);
  try {
    const check = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string };
    if (check.integrity_check !== "ok") throw invalid("the database is damaged");
    const objects = db.prepare("SELECT type, name FROM sqlite_schema").all() as {
      type: string;
      name: string;
    }[];
    if (objects.some((object) => object.type === "trigger" || object.type === "view"))
      throw invalid("the database contains triggers or views");
    const tables = new Set(objects.map((object) => object.name));
    for (const table of ["meta", "projects", "events", "projection_threads", "agents"])
      if (!tables.has(table)) throw invalid(`the table ${table} is missing`);
    const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
      | { value: string }
      | undefined;
    if (version?.value !== SCHEMA_VERSION)
      throw invalid("it was made by an incompatible version of zulv");
  } finally {
    db.close();
  }
}

const readManifest = (dir: string): Manifest =>
  JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;

export function pendingRestore(home: string): RestoreSummary | null {
  const dir = join(home, PENDING);
  if (!existsSync(join(dir, DATABASE))) return null;
  try {
    const { createdAt, threads } = readManifest(dir);
    return { createdAt, threads: threads ?? 0 };
  } catch {
    return null;
  }
}

export const cancelRestore = (home: string): void =>
  rmSync(join(home, PENDING), { recursive: true, force: true });

export async function stageRestore(home: string, rawPath: string): Promise<RestoreSummary> {
  const path = expandHome(rawPath.trim());
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile())
    throw invalid(`no such file ${rawPath}`);
  const staging = mkdtempSync(join(home, "restore-staging-"));
  try {
    await checkEntries(basename(path), dirname(path));
    await tar(["-xzf", basename(path), "-C", staging], dirname(path));
    for (const entry of readdirSync(staging, { recursive: true, encoding: "utf8" })) {
      const info = lstatSync(join(staging, entry));
      if (!info.isFile() && !info.isDirectory()) throw invalid(`unexpected entry ${entry}`);
    }
    const manifest = readManifest(staging);
    if (manifest.format !== FORMAT || manifest.version !== FORMAT_VERSION)
      throw invalid("unknown backup format");
    const database = join(staging, DATABASE);
    checkDatabase(database);
    // 旧备份缺的表和列先补上;再剔除一遍,别让手工改过的文件带进凭据
    const db = openDatabase(database);
    let threads: number;
    try {
      scrub(db);
      threads = Number(
        (db.prepare("SELECT COUNT(*) AS n FROM projection_threads").get() as { n: number }).n,
      );
    } finally {
      db.close();
    }
    writeFileSync(join(staging, MANIFEST), JSON.stringify({ ...manifest, threads }));
    cancelRestore(home);
    renameSync(staging, join(home, PENDING));
    return { createdAt: manifest.createdAt, threads };
  } catch (error) {
    if (error instanceof RpcError) throw error;
    throw invalid(error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** 这台电脑的访问令牌、已配对设备和填过的密钥带到换上去的库里,恢复后不用重新配。 */
function carryCredentials(current: Db, staged: string): void {
  current.prepare("ATTACH DATABASE ? AS staged").run(staged);
  try {
    current.exec(`
      INSERT OR REPLACE INTO staged.meta (key, value)
        SELECT key, value FROM main.meta WHERE key = 'auth_token';
      INSERT OR IGNORE INTO staged.auth_sessions
        (session_id, token_hash, label, scopes_json, created_at, last_seen_at, revoked_at)
        SELECT session_id, token_hash, label, scopes_json, created_at, last_seen_at, revoked_at
        FROM main.auth_sessions;
      UPDATE staged.agents SET env_json = COALESCE(
        (SELECT a.env_json FROM main.agents a WHERE a.agent_id = staged.agents.agent_id), env_json);
      INSERT OR IGNORE INTO staged.agent_settings (agent_id, enabled, env_json, profile_json, color, icon)
        SELECT agent_id, enabled, env_json, profile_json, color, icon FROM main.agent_settings;
      UPDATE staged.agent_settings SET env_json = COALESCE(
        (SELECT a.env_json FROM main.agent_settings a
          WHERE a.agent_id = staged.agent_settings.agent_id), env_json);
      INSERT OR IGNORE INTO staged.plugin_server_config (plugin_name, server, env, headers)
        SELECT plugin_name, server, env, headers FROM main.plugin_server_config
        WHERE plugin_name IN (SELECT name FROM staged.plugins);
    `);
  } finally {
    current.exec("DETACH DATABASE staged");
  }
}

export type RestoreOutcome =
  | { readonly status: "none" }
  | { readonly status: "applied"; readonly previous: string | null }
  | { readonly status: "failed"; readonly error: string };

/**
 * 启动时、打开数据库之前调用。原来的库改名成 `zulv.sqlite.bak-restore-<时间>` 留着;附件只增不删。
 * 出任何问题都保留原库、照常启动;不抛错。
 */
export function applyPendingRestore(options: {
  readonly home: string;
  readonly dbPath: string;
  readonly attachmentsRoot: string;
  readonly now?: Date;
}): RestoreOutcome {
  const { home, dbPath, attachmentsRoot } = options;
  const pending = join(home, PENDING);
  if (!existsSync(pending)) return { status: "none" };
  const staged = join(pending, DATABASE);
  const at = stamp(options.now ?? new Date());
  const mergeAttachments = () => {
    const from = join(pending, ATTACHMENTS);
    if (existsSync(from)) {
      mkdirSync(attachmentsRoot, { recursive: true });
      for (const entry of readdirSync(from))
        if (!existsSync(join(attachmentsRoot, entry)))
          renameSync(join(from, entry), join(attachmentsRoot, entry));
    }
    rmSync(pending, { recursive: true, force: true });
  };
  try {
    // 上次换完库、还没挪完附件就停了
    if (!existsSync(staged)) {
      mergeAttachments();
      return { status: "none" };
    }
    let previous: string | null = null;
    const suffixes = ["", "-wal", "-shm"];
    if (existsSync(dbPath)) {
      const current = new DatabaseSync(dbPath);
      try {
        // 另一个服务端还开着这个库就拿不到独占锁:不换
        current.exec("PRAGMA main.locking_mode = EXCLUSIVE");
        current.exec("BEGIN EXCLUSIVE");
        current.exec("COMMIT");
        carryCredentials(current, staged);
        current.exec("PRAGMA main.wal_checkpoint(TRUNCATE)");
      } finally {
        current.close();
      }
      previous = `${dbPath}.bak-restore-${at}`;
      for (const suffix of suffixes)
        if (existsSync(`${dbPath}${suffix}`))
          renameSync(`${dbPath}${suffix}`, `${previous}${suffix}`);
    } else
      // 没有库却留着 WAL:别让它套到换上来的库上
      for (const suffix of suffixes) rmSync(`${dbPath}${suffix}`, { force: true });
    try {
      renameSync(staged, dbPath);
    } catch (error) {
      if (previous !== null) renameSync(previous, dbPath);
      throw error;
    }
    mergeAttachments();
    return { status: "applied", previous };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 挪开,别每次启动都再试一遍
    try {
      if (existsSync(staged)) renameSync(pending, join(home, `restore-failed-${at}`));
    } catch {
      // 挪不动就留着
    }
    return { status: "failed", error: message };
  }
}
