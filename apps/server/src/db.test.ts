import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "./db.ts";

const enabledRows = (db: ReturnType<typeof openDatabase>) =>
  db.prepare("SELECT agent_id, enabled FROM agent_settings ORDER BY agent_id").all();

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
