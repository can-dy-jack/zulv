import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "./db.ts";
import {
  getSyncedRunOrdinal,
  markSessionSynced,
  putProviderSession,
} from "../provider/providerSessions.ts";

const enabledRows = (db: ReturnType<typeof openDatabase>) =>
  db.prepare("SELECT agent_id, enabled FROM agent_settings ORDER BY agent_id").all();

describe("provider session cursor", () => {
  it("backfills old sessions with the thread's latest run, once, and resets on a new session id", () => {
    const path = join(mkdtempSync(join(tmpdir(), "zulv-db-")), "zulv.sqlite");
    const first = openDatabase(path);
    // a database from before the cursor existed
    first.exec("DROP TABLE provider_sessions");
    first.exec(
      `CREATE TABLE provider_sessions (
         thread_id TEXT NOT NULL, provider TEXT NOT NULL, native_session_id TEXT NOT NULL,
         updated_at TEXT NOT NULL, PRIMARY KEY (thread_id, provider))`,
    );
    first
      .prepare(
        "INSERT INTO provider_sessions (thread_id, provider, native_session_id, updated_at) VALUES ('t1', 'pi', 's1', 'now'), ('t2', 'pi', 's2', 'now')",
      )
      .run();
    for (const ordinal of [1, 2, 3])
      first
        .prepare(
          "INSERT INTO projection_runs (run_id, thread_id, ordinal, status, payload_json) VALUES (?, 't1', ?, 'completed', '{}')",
        )
        .run(`r${ordinal}`, ordinal);
    first.close();

    const db = openDatabase(path);
    expect(getSyncedRunOrdinal(db, "t1", "pi")).toBe(3);
    expect(getSyncedRunOrdinal(db, "t2", "pi")).toBe(0);

    markSessionSynced(db, "t1", "pi", 2);
    expect(getSyncedRunOrdinal(db, "t1", "pi")).toBe(3);
    markSessionSynced(db, "t1", "pi", 5);
    putProviderSession(db, "t1", "pi", "s1");
    expect(getSyncedRunOrdinal(db, "t1", "pi")).toBe(5);
    putProviderSession(db, "t1", "pi", "s9");
    expect(getSyncedRunOrdinal(db, "t1", "pi")).toBe(0);
    db.close();
  });
});

describe("built-in agents in use when they stopped being on by default", () => {
  it("keeps the ones threads or sessions use on, once, and leaves the rest to the new defaults", () => {
    const path = join(mkdtempSync(join(tmpdir(), "zulv-db-")), "zulv.sqlite");
    const first = openDatabase(path);
    // a database from before the change: no marker yet
    first.prepare("DELETE FROM meta WHERE key = 'agent_defaults_v2'").run();
    first
      .prepare(
        "INSERT INTO projection_threads (thread_id, project_id, title, updated_at, payload_json) VALUES (?, 'p', 't', 'now', ?)",
      )
      .run("t1", JSON.stringify({ id: "t1", agentId: "opencode" }));
    first
      .prepare(
        "INSERT INTO projection_threads (thread_id, project_id, title, updated_at, payload_json) VALUES (?, 'p', 't', 'now', ?)",
      )
      .run("t2", JSON.stringify({ id: "t2" }));
    first
      .prepare(
        "INSERT INTO provider_sessions (thread_id, provider, native_session_id, updated_at) VALUES ('t3', 'omp', 's', 'now')",
      )
      .run();
    first.close();

    const second = openDatabase(path);
    expect(enabledRows(second)).toEqual([
      { agent_id: "omp", enabled: 1 },
      { agent_id: "opencode", enabled: 1 },
    ]);

    // the user switches one off; reopening must not turn it back on
    second.prepare("UPDATE agent_settings SET enabled = 0 WHERE agent_id = 'omp'").run();
    second.close();
    const third = openDatabase(path);
    expect(enabledRows(third)).toEqual([
      { agent_id: "omp", enabled: 0 },
      { agent_id: "opencode", enabled: 1 },
    ]);
    third.close();
  });

  it("does nothing for a fresh database", () => {
    const db = openDatabase(":memory:");
    expect(enabledRows(db)).toEqual([]);
  });
});
