import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { getToolDetail } from "../orchestration/projection.ts";
import { openDatabase } from "../persistence/db.ts";
import { requestClearCaches } from "./desktopCaches.ts";
import { createStorage, type StorageOptions } from "./storage.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(path: string, bytes = 8192): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.alloc(bytes, 1));
  return path;
}

/** 把目录的修改时间拨到两小时前,过了安装目录的保护期。 */
function age(...paths: string[]): void {
  const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const path of paths) utimesSync(path, past, past);
}

function setup(over: Partial<StorageOptions> = {}, busy: ReadonlySet<string> = new Set()) {
  const root = mkdtempSync(join(tmpdir(), "zulv-storage-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home);
  const toolsDir = join(home, "tools");
  const dbPath = join(home, "zulv.sqlite");
  const db = openDatabase(dbPath);
  const storage = createStorage({
    db,
    dbPath,
    home,
    logDir: join(home, "logs"),
    dirs: {
      worktrees: join(home, "worktrees"),
      profiles: join(home, "profiles"),
      attachments: join(home, "attachments"),
      sessions: join(home, "pi-sessions"),
      scratch: join(home, "scratch"),
      plugins: join(home, "plugins"),
    },
    toolInstalls: () => ({
      dir: toolsDir,
      used: new Map([
        ["claude", { name: "Claude", versions: new Set(["2.0"]) }],
        ["codex", { name: "Codex", versions: new Set<string>() }],
      ]),
      busy: (key) => busy.has(key),
    }),
    ...over,
  });
  return { root, home, toolsDir, dbPath, db, storage };
}

const category = async (storage: ReturnType<typeof createStorage>, id: string) =>
  (await storage.report()).categories.find((item) => item.id === id);

describe("storage", () => {
  it("accounts for every part of the data directory", async () => {
    const { home, storage } = setup();
    write(join(home, "attachments", "a1"));
    write(join(home, "acp-registry.json"));
    const report = await storage.report();
    expect(report.home).toBe(home);
    expect(report.categories.map((item) => item.id)).toEqual(
      expect.arrayContaining(["database", "attachments", "other"]),
    );
    // 空目录和不存在的目录不出现;非桌面版没有缓存类
    expect(report.categories.map((item) => item.id)).not.toContain("plugins");
    expect(report.categories.map((item) => item.id)).not.toContain("caches");
    expect(report.totalBytes).toBe(
      report.categories.reduce((total, item) => total + (item.bytes ?? 0), 0),
    );
  });

  it("removes only tool versions nothing uses", async () => {
    const { toolsDir, storage } = setup();
    const keep = [
      // 在用版本
      write(join(toolsDir, "claude", "2.0", "bin")),
      // 在用版本没装好:这个键下什么都不动
      write(join(toolsDir, "codex", "0.9", "bin")),
      // 刚装的(可能正在添加 Provider)
      write(join(toolsDir, "fresh", "1.0", "bin")),
    ];
    const stale = [
      write(join(toolsDir, "claude", "1.0", "bin")),
      write(join(toolsDir, "claude", ".installing-x", "bin")),
      write(join(toolsDir, "removed", "1.0", "bin")),
    ];
    age(
      join(toolsDir, "claude", "1.0"),
      join(toolsDir, "claude", "2.0"),
      join(toolsDir, "claude", ".installing-x"),
      join(toolsDir, "codex", "0.9"),
      join(toolsDir, "removed"),
    );
    const tools = await category(storage, "tools");
    expect(tools?.cleanup?.action).toBe("tools");
    expect(tools?.details.filter((detail) => detail.stale).map((detail) => detail.name)).toEqual(
      expect.arrayContaining(["Claude 1.0", "removed"]),
    );
    const { freedBytes } = await storage.cleanup("tools");
    expect(freedBytes).toBeGreaterThan(0);
    for (const file of keep) expect(existsSync(file)).toBe(true);
    for (const file of stale) expect(existsSync(file)).toBe(false);
  });

  it("leaves a tool alone while it is being installed", async () => {
    const { toolsDir, storage } = setup({}, new Set(["claude"]));
    const old = write(join(toolsDir, "claude", "1.0", "bin"));
    age(join(toolsDir, "claude", "1.0"));
    await storage.cleanup("tools");
    expect(existsSync(old)).toBe(true);
  });

  it("removes database copies and rotated logs but not the live files", async () => {
    const { home, dbPath, storage } = setup();
    const copy = write(`${dbPath}.bak-manual`);
    const current = write(join(home, "logs", "server.log"));
    const rotated = write(join(home, "logs", "server.log.1"));
    await storage.cleanup("databaseBackups");
    await storage.cleanup("logs");
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(rotated)).toBe(false);
    expect(existsSync(current)).toBe(true);
    expect(existsSync(dbPath)).toBe(true);
  });

  it("compacts the database without losing rows", async () => {
    const { db, storage } = setup();
    db.exec("CREATE TABLE filler (body BLOB)");
    db.prepare("INSERT INTO filler VALUES (?)").run(Buffer.alloc(4 * 1024 * 1024, 1));
    db.exec("DELETE FROM filler");
    db.prepare("INSERT INTO meta (key, value) VALUES ('kept', 'yes')").run();
    expect((await category(storage, "database"))?.cleanup?.action).toBe("database");
    const { freedBytes } = await storage.cleanup("database");
    expect(freedBytes).toBeGreaterThan(3 * 1024 * 1024);
    expect(db.prepare("SELECT value FROM meta WHERE key = 'kept'").get()).toEqual({
      value: "yes",
    });
  });

  it("refuses to compact while a run is active", async () => {
    const { db, storage } = setup();
    db.prepare("INSERT INTO projection_runs VALUES ('r1', 't1', 1, 'running', ?)").run(
      JSON.stringify({
        id: "r1",
        threadId: "t1",
        ordinal: 1,
        status: "running",
        userItemId: "i1",
        stopRequested: false,
        startedAt: null,
        completedAt: null,
        error: null,
      }),
    );
    await expect(storage.cleanup("database")).rejects.toThrow(/conversation is running/);
  });

  it("counts desktop caches and asks the shell to clear them, keeping site data", async () => {
    const root = mkdtempSync(join(tmpdir(), "zulv-userdata-"));
    roots.push(root);
    const partition = join(root, "Partitions", "zulv-browser");
    const cached = write(join(partition, "Cache", "blob"));
    const cookies = write(join(partition, "Cookies"));
    const { storage } = setup({
      desktop: {
        userDataDir: root,
        clearCaches: async () => rmSync(join(partition, "Cache"), { recursive: true }),
      },
    });
    expect((await category(storage, "caches"))?.cleanup?.bytes).toBeGreaterThan(0);
    expect((await category(storage, "browserData"))?.bytes).toBeGreaterThan(0);
    expect((await storage.cleanup("caches")).freedBytes).toBeGreaterThan(0);
    expect(existsSync(cached)).toBe(false);
    expect(existsSync(cookies)).toBe(true);
  });

  it("clears tool details of old settled conversations only", async () => {
    const { db, storage } = setup();
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const detail = JSON.stringify({ blocks: [{ type: "text", text: "x".repeat(10_000) }] });
    for (const [id, settledAt] of [
      ["old", daysAgo(40)],
      ["recent", daysAgo(5)],
      ["open", undefined],
    ] as const) {
      db.prepare("INSERT INTO projection_threads VALUES (?, 'p', 't', 'now', ?)").run(
        id,
        JSON.stringify(settledAt === undefined ? {} : { settledAt }),
      );
      db.prepare("INSERT INTO tool_details VALUES (?, ?, ?)").run(`item-${id}`, id, detail);
    }
    const found = storage.oldToolDetails(30);
    expect(found.threads).toBe(1);
    expect(found.bytes).toBeGreaterThan(9000);
    expect(await storage.clearToolDetails(30)).toEqual(found);
    expect(getToolDetail(db, "old", "item-old")).toEqual({ blocks: [], cleared: true });
    for (const id of ["recent", "open"])
      expect(getToolDetail(db, id, `item-${id}`)).toEqual(JSON.parse(detail));
    expect(storage.oldToolDetails(30)).toEqual({ threads: 0, bytes: 0 });
  });

  it("rejects clearing caches outside the desktop app", async () => {
    await expect(setup().storage.cleanup("caches")).rejects.toThrow(/desktop app/);
  });
});

describe("requestClearCaches", () => {
  const peer = (answer: (id: string) => unknown) => {
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
      send: (message: { id: string }) =>
        queueMicrotask(() => emitter.emit("message", answer(message.id))),
    });
  };

  it("resolves on the matching reply and reports the shell's error", async () => {
    const ok = peer((id) => ({ type: "zulv:clear-caches:done", id }));
    await expect(requestClearCaches(ok)).resolves.toBeUndefined();
    expect(ok.listenerCount("message")).toBe(0);
    const failed = peer((id) => ({ type: "zulv:clear-caches:done", id, error: "nope" }));
    await expect(requestClearCaches(failed)).rejects.toThrow("nope");
  });

  it("gives up when nobody answers", async () => {
    await expect(
      requestClearCaches(
        peer(() => ({})),
        10,
      ),
    ).rejects.toThrow(/in time/);
  });
});
