import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { openDatabase, type Db } from "../persistence/db.ts";
import {
  applyPendingRestore,
  cancelRestore,
  exportBackup,
  pendingRestore,
  stageRestore,
} from "./backup.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const temp = (): string => {
  const root = mkdtempSync(join(tmpdir(), "zulv-backup-test-"));
  roots.push(root);
  return root;
};

/** 一台"电脑":数据目录、库和一个附件;`who` 区分两台的内容。 */
function machine(who: string) {
  const home = temp();
  const dbPath = join(home, "zulv.sqlite");
  const attachmentsRoot = join(home, "attachments");
  mkdirSync(join(attachmentsRoot, who), { recursive: true });
  writeFileSync(join(attachmentsRoot, who, "说明 文档.txt"), who);
  mkdirSync(join(attachmentsRoot, ".partial"));
  writeFileSync(join(attachmentsRoot, ".partial", "half"), "x");
  const db = openDatabase(dbPath);
  const run = (sql: string, ...values: string[]) => db.prepare(sql).run(...values);
  run("INSERT INTO meta (key, value) VALUES ('auth_token', ?)", `SECRET-token-${who}`);
  run(
    "INSERT INTO auth_sessions (session_id, token_hash, label, scopes_json, created_at) VALUES (?, ?, 'p', '[]', 'now')",
    `s-${who}`,
    `SECRET-hash-${who}`,
  );
  run(
    "INSERT INTO agents (agent_id, name, kind, command_json, created_at, env_json) VALUES ('mine', 'Mine', 'acp', '[\"mine\"]', 'now', ?)",
    JSON.stringify({ API_KEY: `SECRET-env-${who}` }),
  );
  run(
    "INSERT INTO agent_settings (agent_id, enabled, env_json) VALUES ('claude', 1, ?)",
    JSON.stringify({ API_KEY: `SECRET-builtin-${who}` }),
  );
  run(
    "INSERT INTO plugins (name, origin, content_hash, installed_at, updated_at) VALUES ('p', ?, 'h', 'now', 'now')",
    JSON.stringify({ kind: "git", url: `https://me:SECRET-git-${who}@example.com/r.git` }),
  );
  run(
    "INSERT INTO plugin_server_config (plugin_name, server, env) VALUES ('p', 's', ?)",
    JSON.stringify([{ name: "K", value: `SECRET-plugin-${who}` }]),
  );
  run(
    "INSERT INTO provider_sessions (thread_id, provider, native_session_id, updated_at) VALUES ('t', 'claude', 'n', 'now')",
  );
  run(
    "INSERT INTO projection_threads (thread_id, project_id, title, updated_at, payload_json) VALUES ('t', 'pr', ?, 'now', '{}')",
    `title ${who}`,
  );
  run(
    "INSERT INTO projection_runs (run_id, thread_id, ordinal, status, payload_json) VALUES ('q', 't', 1, 'queued', '{\"status\":\"queued\"}')",
  );
  return { home, dbPath, attachmentsRoot, db };
}

const value = (db: Db, sql: string): unknown => Object.values(db.prepare(sql).get() ?? {})[0];

async function backupOf(who: string) {
  const source = machine(who);
  const directory = temp();
  const result = await exportBackup({
    db: source.db,
    home: source.home,
    attachmentsRoot: source.attachmentsRoot,
    directory,
    now: new Date(2026, 0, 2, 3, 4, 5),
  });
  return { source, directory, result };
}

describe("backup", () => {
  it("exports conversations and attachments without secrets, leaving the source untouched", async () => {
    const { source, directory, result } = await backupOf("old");
    expect(result.path).toBe(join(directory, "zulv-backup-20260102-030405.tar.gz"));
    expect(readdirSync(directory)).toEqual(["zulv-backup-20260102-030405.tar.gz"]);
    expect(readdirSync(source.home).filter((name) => name.startsWith("backup-"))).toEqual([]);

    const unpacked = temp();
    execFileSync("tar", ["-xzf", result.path, "-C", unpacked], {
      env: { ...process.env, LC_ALL: "en_US.UTF-8" },
    });
    const file = join(unpacked, "zulv.sqlite");
    // 删掉的行也不能残留在空页里
    expect(readFileSync(file).includes("SECRET-")).toBe(false);
    expect(readFileSync(join(unpacked, "attachments", "old", "说明 文档.txt"), "utf8")).toBe("old");
    expect(existsSync(join(unpacked, "attachments", ".partial"))).toBe(false);
    const db = new DatabaseSync(file);
    expect(value(db, "SELECT title FROM projection_threads")).toBe("title old");
    expect(value(db, "SELECT status FROM projection_runs")).toBe("cancelled");
    expect(value(db, "SELECT COUNT(*) FROM provider_sessions")).toBe(0);
    db.close();

    expect(value(source.db, "SELECT COUNT(*) FROM provider_sessions")).toBe(1);
    expect(value(source.db, "SELECT status FROM projection_runs")).toBe("queued");
  });

  it("swaps the backup in at startup, keeping this machine's credentials and the old database", async () => {
    const { result } = await backupOf("old");
    const target = machine("new");
    const summary = await stageRestore(target.home, result.path);
    expect(summary.threads).toBe(1);
    expect(pendingRestore(target.home)).toEqual(summary);
    target.db.close();

    const outcome = applyPendingRestore(target);
    expect(outcome.status).toBe("applied");
    const db = openDatabase(target.dbPath);
    expect(value(db, "SELECT title FROM projection_threads")).toBe("title old");
    expect(value(db, "SELECT value FROM meta WHERE key = 'auth_token'")).toBe("SECRET-token-new");
    expect(value(db, "SELECT session_id FROM auth_sessions")).toBe("s-new");
    expect(value(db, "SELECT env_json FROM agents")).toContain("SECRET-env-new");
    expect(value(db, "SELECT env_json FROM agent_settings")).toContain("SECRET-builtin-new");
    expect(value(db, "SELECT env FROM plugin_server_config")).toContain("SECRET-plugin-new");
    db.close();

    const previous = outcome.status === "applied" ? outcome.previous! : "";
    const kept = new DatabaseSync(previous);
    expect(value(kept, "SELECT title FROM projection_threads")).toBe("title new");
    kept.close();
    for (const who of ["old", "new"])
      expect(existsSync(join(target.attachmentsRoot, who, "说明 文档.txt"))).toBe(true);
    expect(pendingRestore(target.home)).toBeNull();
    expect(applyPendingRestore(target).status).toBe("none");
  });

  it("keeps the current data while another process still has the database open", async () => {
    const { result } = await backupOf("old");
    const target = machine("new");
    await stageRestore(target.home, result.path);
    // target.db 还开着,相当于另一个服务端
    expect(applyPendingRestore(target).status).toBe("failed");
    expect(value(target.db, "SELECT title FROM projection_threads")).toBe("title new");
    expect(pendingRestore(target.home)).toBeNull();
  });

  it("can be cancelled", async () => {
    const { result } = await backupOf("old");
    const target = machine("new");
    await stageRestore(target.home, result.path);
    cancelRestore(target.home);
    target.db.close();
    expect(applyPendingRestore(target).status).toBe("none");
  });

  it("rejects files that are not our backups", async () => {
    const target = machine("new");
    const dir = temp();
    writeFileSync(join(dir, "junk.tar.gz"), "junk");
    writeFileSync(join(dir, "extra"), "x");
    execFileSync("tar", ["-czf", "extra.tar.gz", "extra"], { cwd: dir });
    mkdirSync(join(dir, "attachments"));
    symlinkSync("/etc/hosts", join(dir, "attachments", "link"));
    execFileSync("tar", ["-czf", "link.tar.gz", "attachments"], { cwd: dir });
    writeFileSync(join(dir, "manifest.json"), '{"format":"zulv-backup","version":1}');
    writeFileSync(join(dir, "zulv.sqlite"), "not a database");
    execFileSync("tar", ["-czf", "bad-db.tar.gz", "manifest.json", "zulv.sqlite"], { cwd: dir });
    for (const name of ["junk", "extra", "link", "bad-db", "missing"])
      await expect(stageRestore(target.home, join(dir, `${name}.tar.gz`))).rejects.toThrow(
        /not a usable zulv backup/,
      );
    expect(readdirSync(target.home).filter((name) => name.startsWith("restore-"))).toEqual([]);
  });

  it("refuses to export into something that is not a directory", async () => {
    const source = machine("old");
    await expect(exportBackup({ ...source, directory: join(source.home, "nope") })).rejects.toThrow(
      /Not an existing directory/,
    );
  });
});
