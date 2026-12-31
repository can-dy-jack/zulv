import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type {
  OldToolDetails,
  StorageCategory,
  StorageCategoryId,
  StorageCleanupAction,
  StorageDetail,
  StorageReport,
  ToolDetailAge,
} from "@zulv/contracts";
import { BROWSER_PARTITION } from "@zulv/shared/browser";
import type { ToolInstalls } from "../agents/agents.ts";
import { RpcError } from "../errors.ts";
import { ref } from "../messages.ts";
import { listActiveRuns } from "../orchestration/projection.ts";
import type { Db } from "../persistence/db.ts";
import { diskUsage } from "../workspace/worktreeCleanup.ts";
import {
  cancelRestore,
  defaultBackupDirectory,
  exportBackup,
  pendingRestore,
  stageRestore,
} from "./backup.ts";

/** 桌面版才有:数据目录之外、归 Electron 管的那部分。 */
export interface DesktopStorage {
  readonly userDataDir: string;
  clearCaches(): Promise<void>;
}

export interface StorageOptions {
  readonly db: Db;
  readonly dbPath: string;
  /** 数据目录(`ZULV_HOME`);下面各目录里没提到的东西记进"其他"。 */
  readonly home: string;
  readonly logDir: string;
  readonly dirs: {
    readonly worktrees: string;
    readonly profiles: string;
    readonly attachments: string;
    readonly sessions: string;
    readonly scratch: string;
    readonly plugins: string;
  };
  readonly toolInstalls: () => ToolInstalls;
  readonly desktop?: DesktopStorage;
  readonly now?: () => number;
}

/** 刚动过的安装目录不清:添加 Provider 时装完到写库之间,还没有记录指着它。 */
const TOOL_GRACE_MS = 60 * 60 * 1000;
/** 数据库里能回收的不到这么多就不出清理按钮。 */
const MIN_COMPACT_BYTES = 1024 * 1024;

const BROWSER_CACHES = [
  "Cache",
  "Code Cache",
  "Service Worker",
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
];
const WINDOW_CACHES = [
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GraphiteDawnCache",
];
const ROTATED_LOG = /\.log\.\d+$/;
/** 清过的详情留一个记号,界面据此说"已清理",不会当成本来就没有输出。 */
const CLEARED_DETAIL = JSON.stringify({ blocks: [], cleared: true });
const DAY_MS = 24 * 60 * 60 * 1000;
/** 收纳时间早于 `?` 的对话。 */
const OLD_SETTLED_THREADS = `SELECT thread_id FROM projection_threads
  WHERE json_extract(payload_json, '$.settledAt') <= ?`;

const entries = (dir: string) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** 文件或目录占的字节;不存在(或是符号链接)是 0,读不出来是 null。 */
async function sizeOf(path: string): Promise<number | null> {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) return 0;
  if (info.isDirectory()) return diskUsage(path);
  return info.isFile() ? info.size : 0;
}

const sum = (values: ReadonlyArray<number | null>): number =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);

const sumOf = async (paths: ReadonlyArray<string>): Promise<number> =>
  sum(await Promise.all(paths.map(sizeOf)));

export function createStorage(options: StorageOptions) {
  const { db, dirs, desktop } = options;
  const now = options.now ?? Date.now;
  const dbFiles = [options.dbPath, `${options.dbPath}-wal`, `${options.dbPath}-shm`];

  const backups = (): string[] => {
    const prefix = `${basename(options.dbPath)}.bak`;
    const dir = dirname(options.dbPath);
    return entries(dir)
      .filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
      .map((entry) => join(dir, entry.name));
  };

  const rotatedLogs = (): string[] =>
    entries(options.logDir)
      .filter((entry) => entry.isFile() && ROTATED_LOG.test(entry.name))
      .map((entry) => join(options.logDir, entry.name));

  const cachePaths = () => {
    if (desktop === undefined) return { browser: [], window: [], partition: null };
    const partition = join(
      desktop.userDataDir,
      "Partitions",
      BROWSER_PARTITION.replace("persist:", ""),
    );
    return {
      browser: BROWSER_CACHES.map((name) => join(partition, name)),
      window: WINDOW_CACHES.map((name) => join(desktop.userDataDir, name)),
      partition,
    };
  };

  /**
   * tools 目录里的每一份,以及能不能清:没有 Provider 指着的安装键整个能清;指着的键只清
   * 在用版本之外的(在用版本没装好时一个都不动)。正在安装 / 升级的、一小时内动过的不碰。
   */
  const toolEntries = (): { path: string; name: string; stale: boolean }[] => {
    const installs = options.toolInstalls();
    const old = (path: string) => {
      const info = lstatSync(path, { throwIfNoEntry: false });
      return info !== undefined && now() - info.mtimeMs > TOOL_GRACE_MS;
    };
    return entries(installs.dir).flatMap((keyEntry) => {
      if (!keyEntry.isDirectory()) return [];
      const key = keyEntry.name;
      const keyDir = join(installs.dir, key);
      const busy = installs.busy(key);
      const use = installs.used.get(key);
      if (use === undefined) return [{ path: keyDir, name: key, stale: !busy && old(keyDir) }];
      return entries(keyDir).map((entry) => {
        const path = join(keyDir, entry.name);
        const leftover = entry.name.startsWith(".installing-");
        const unused = leftover || (use.versions.size > 0 && !use.versions.has(entry.name));
        return {
          path,
          name: `${use.name} ${entry.name}`,
          stale: !busy && unused && old(path),
        };
      });
    });
  };

  const databaseParts = (): { details: StorageDetail[]; free: number } => {
    const pragma = (name: string) =>
      Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0] ?? 0);
    const pageSize = pragma("page_size");
    const free = pragma("freelist_count") * pageSize;
    let tables: { name: string; bytes: number }[];
    try {
      tables = db
        .prepare(
          `SELECT s.tbl_name AS name, SUM(d.pgsize) AS bytes
             FROM dbstat d JOIN sqlite_schema s ON s.name = d.name GROUP BY s.tbl_name`,
        )
        .all() as { name: string; bytes: number }[];
    } catch {
      // 这个 SQLite 没带 dbstat:只报得出空页
      return { details: [{ name: "free", bytes: free }], free };
    }
    const parts = new Map<string, number>([
      ["toolDetails", 0],
      ["conversations", 0],
      ["events", 0],
      ["other", 0],
    ]);
    for (const { name, bytes } of tables) {
      const part =
        name === "tool_details"
          ? "toolDetails"
          : name.startsWith("projection_")
            ? "conversations"
            : ["events", "command_receipts", "effect_outbox"].includes(name)
              ? "events"
              : "other";
      parts.set(part, parts.get(part)! + bytes);
    }
    parts.set("free", free);
    return { details: [...parts].map(([name, bytes]) => ({ name, bytes })), free };
  };

  async function report(): Promise<StorageReport> {
    const categories: StorageCategory[] = [];
    const add = (
      id: StorageCategoryId,
      bytes: number | null,
      details: ReadonlyArray<StorageDetail> = [],
      cleanup?: { action: StorageCleanupAction; bytes: number },
    ) => {
      if (bytes === 0) return;
      categories.push({
        id,
        bytes,
        details,
        ...(cleanup === undefined || cleanup.bytes <= 0 ? {} : { cleanup }),
      });
    };

    const database = databaseParts();
    const walBytes = (await sizeOf(`${options.dbPath}-wal`)) ?? 0;
    const reclaimable = database.free + walBytes;
    add(
      "database",
      await sumOf(dbFiles),
      database.details,
      reclaimable >= MIN_COMPACT_BYTES ? { action: "database", bytes: reclaimable } : undefined,
    );

    const copies = await Promise.all(
      backups().map(async (path) => ({
        name: basename(path),
        bytes: await sizeOf(path),
        stale: true,
      })),
    );
    const copiesBytes = sum(copies.map((copy) => copy.bytes));
    add("databaseBackups", copiesBytes, copies, {
      action: "databaseBackups",
      bytes: copiesBytes,
    });

    const toolsDir = options.toolInstalls().dir;
    const tools = await Promise.all(
      toolEntries().map(async ({ path, name, stale }) => ({
        name,
        bytes: await sizeOf(path),
        ...(stale ? { stale } : {}),
      })),
    );
    add("tools", await sizeOf(toolsDir), tools, {
      action: "tools",
      bytes: sum(tools.filter((tool) => tool.stale).map((tool) => tool.bytes)),
    });

    const caches = cachePaths();
    const browserCache = await sumOf(caches.browser);
    const windowCache = await sumOf(caches.window);
    add(
      "caches",
      browserCache + windowCache,
      [
        { name: "browser", bytes: browserCache },
        { name: "window", bytes: windowCache },
      ],
      { action: "caches", bytes: browserCache + windowCache },
    );
    if (caches.partition !== null) {
      const partition = await sizeOf(caches.partition);
      add("browserData", partition === null ? null : Math.max(0, partition - browserCache));
    }

    const plain = [
      ["worktrees", dirs.worktrees],
      ["profiles", dirs.profiles],
      ["attachments", dirs.attachments],
      ["sessions", dirs.sessions],
      ["scratch", dirs.scratch],
      ["plugins", dirs.plugins],
    ] as const;
    for (const [id, dir] of plain) add(id, await sizeOf(dir));

    const rotated = await sumOf(rotatedLogs());
    add("logs", await sizeOf(options.logDir), [], { action: "logs", bytes: rotated });

    // 其余:数据目录(和桌面版 userData)里没归到上面任何一类的
    const counted = new Set(
      [
        ...dbFiles,
        ...backups(),
        toolsDir,
        options.logDir,
        ...Object.values(dirs),
        ...caches.window,
        ...(desktop === undefined ? [] : [options.home, join(desktop.userDataDir, "Partitions")]),
      ].map((path) => resolve(path)),
    );
    const roots = [options.home, ...(desktop === undefined ? [] : [desktop.userDataDir])];
    const rest = roots.flatMap((root) =>
      entries(root)
        .map((entry) => resolve(root, entry.name))
        .filter((path) => !counted.has(path)),
    );
    add("other", await sumOf(rest));

    return {
      home: options.home,
      backupDirectory: defaultBackupDirectory(),
      pendingRestore: pendingRestore(options.home),
      totalBytes: sum(categories.map((category) => category.bytes)),
      categories: categories.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)),
    };
  }

  /** 删掉这些文件和目录,返回腾出的字节数。 */
  async function removeAll(paths: ReadonlyArray<string>): Promise<number> {
    let freed = 0;
    for (const path of paths) {
      const bytes = (await sizeOf(path)) ?? 0;
      rmSync(path, { recursive: true, force: true });
      freed += bytes;
    }
    return freed;
  }

  /** VACUUM 是同步的,大库要一两秒,期间服务端不响应:有回合在跑时不做。 */
  const assertIdle = () => {
    if (listActiveRuns(db).length > 0) throw new RpcError("rejected", ref("storage.busy"));
  };

  const compact = async (): Promise<number> => {
    const before = await sumOf(dbFiles);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.exec("VACUUM");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return Math.max(0, before - (await sumOf(dbFiles)));
  };

  const cutoffOf = (days: ToolDetailAge) => new Date(now() - days * DAY_MS).toISOString();

  const oldToolDetails = (days: ToolDetailAge): OldToolDetails => {
    const row = db
      .prepare(
        `SELECT COUNT(DISTINCT thread_id) AS threads,
                COALESCE(SUM(MAX(length(CAST(payload_json AS BLOB)) - ?, 0)), 0) AS bytes
           FROM tool_details
          WHERE payload_json != ? AND thread_id IN (${OLD_SETTLED_THREADS})`,
      )
      .get(CLEARED_DETAIL.length, CLEARED_DETAIL, cutoffOf(days)) as {
      threads: number;
      bytes: number;
    };
    return { threads: Number(row.threads), bytes: Number(row.bytes) };
  };

  async function clearToolDetails(days: ToolDetailAge): Promise<OldToolDetails> {
    assertIdle();
    const found = oldToolDetails(days);
    db.prepare(
      `UPDATE tool_details SET payload_json = ?
        WHERE payload_json != ? AND thread_id IN (${OLD_SETTLED_THREADS})`,
    ).run(CLEARED_DETAIL, CLEARED_DETAIL, cutoffOf(days));
    await compact();
    return found;
  }

  async function cleanup(action: StorageCleanupAction): Promise<{ freedBytes: number }> {
    switch (action) {
      case "database":
        assertIdle();
        return { freedBytes: await compact() };
      case "databaseBackups":
        return { freedBytes: await removeAll(backups()) };
      case "tools": {
        const stale = toolEntries().filter((entry) => entry.stale);
        const freedBytes = await removeAll(stale.map((entry) => entry.path));
        const toolsDir = options.toolInstalls().dir;
        for (const parent of new Set(stale.map((entry) => dirname(entry.path))))
          if (parent !== toolsDir && existsSync(parent) && entries(parent).length === 0)
            rmdirSync(parent);
        return { freedBytes };
      }
      case "logs":
        return { freedBytes: await removeAll(rotatedLogs()) };
      case "caches": {
        if (desktop === undefined)
          throw new RpcError("rejected", "Caches can only be cleared in the desktop app.");
        const { browser, window } = cachePaths();
        const before = await sumOf([...browser, ...window]);
        await desktop.clearCaches();
        return { freedBytes: Math.max(0, before - (await sumOf([...browser, ...window]))) };
      }
    }
  }

  return {
    report,
    cleanup,
    oldToolDetails,
    clearToolDetails,
    exportBackup: (directory: string) =>
      exportBackup({
        db,
        home: options.home,
        attachmentsRoot: dirs.attachments,
        directory,
      }),
    stageRestore: (path: string) => stageRestore(options.home, path),
    cancelRestore: () => cancelRestore(options.home),
  };
}

export type Storage = ReturnType<typeof createStorage>;
