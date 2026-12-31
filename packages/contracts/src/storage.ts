import * as Schema from "effect/Schema";

/** 能一键清理的几样东西;都可以重新生成,或者是用过就没用的。 */
export const StorageCleanupAction = Schema.Literals([
  /** 压缩数据库:回收删掉的对话留下的空页,截断 WAL。不删任何记录。 */
  "database",
  /** 数据目录里数据库的旧副本(`zulv.sqlite.bak*`)。 */
  "databaseBackups",
  /** zulv 装的 agent 里不再使用的版本和安装残留。 */
  "tools",
  /** 滚动出去的旧日志。 */
  "logs",
  /** 桌面版:内置浏览器和应用窗口的缓存,保留 Cookie 和网站数据。 */
  "caches",
]);
export type StorageCleanupAction = typeof StorageCleanupAction.Type;

export type StorageCategoryId =
  | "tools"
  | "caches"
  | "browserData"
  | "database"
  | "databaseBackups"
  | "worktrees"
  | "profiles"
  | "attachments"
  | "sessions"
  | "scratch"
  | "plugins"
  | "logs"
  | "other";

export interface StorageDetail {
  /** `database` 和 `caches` 是固定的部位代号,由界面翻译;其余是原样显示的名字。 */
  readonly name: string;
  readonly bytes: number | null;
  /** 清理时会删掉的那些。 */
  readonly stale?: boolean;
}

export interface StorageCategory {
  readonly id: StorageCategoryId;
  /** 读不出来(超时等)是 null。 */
  readonly bytes: number | null;
  /** 现在能清出多少;没有可清的就没有这个字段。 */
  readonly cleanup?: { readonly action: StorageCleanupAction; readonly bytes: number };
  readonly details: ReadonlyArray<StorageDetail>;
}

/** 清理工具详情时,对话收纳超过多少天才算旧。 */
export const ToolDetailAge = Schema.Literals([7, 30, 90, 180]);
export type ToolDetailAge = typeof ToolDetailAge.Type;

/** 旧对话里可以清掉(或刚清掉)的工具调用详情。 */
export interface OldToolDetails {
  readonly threads: number;
  readonly bytes: number;
}

export interface BackupResult {
  /** 服务端那台电脑上的备份文件。 */
  readonly path: string;
  readonly bytes: number;
}

/** 已经读进来、等下次启动时换上的备份。 */
export interface RestoreSummary {
  readonly createdAt: string;
  readonly threads: number;
}

export interface StorageReport {
  /** 服务端那台电脑上的数据目录。 */
  readonly home: string;
  /** 导出备份默认放哪儿(服务端那台电脑上的目录)。 */
  readonly backupDirectory: string;
  readonly pendingRestore: RestoreSummary | null;
  readonly totalBytes: number;
  readonly categories: ReadonlyArray<StorageCategory>;
}
