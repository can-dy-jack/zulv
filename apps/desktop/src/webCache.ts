import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

/*
 * 主窗口的缓存只留当前这一版网页的。
 *
 * 服务端给 `assets/` 下带哈希的文件发 `immutable`(apps/server 的 api/ws.ts),同一版里打开很快;
 * 但每次构建文件名都会变,旧版本的文件再也不会被请求,只能等 Chromium 按它自己的上限淘汰,
 * 一台经常更新的机器上攒到过近 700 MB。所以启动时比较网页的构建,变了就清空主窗口的 HTTP 缓存和 V8 代码缓存。
 * 资源本来就从本机服务端读,清掉的代价只是更新后第一次打开没有缓存。只清缓存:localStorage 里的偏好不动。
 */

/**
 * 网页构建的标识:`assets/` 里文件名(带哈希)的集合。被长期缓存的正是这些地址,集合没变就没有过期的条目。
 * 不用应用版本号:本地打包不改版本号。目录读不了返回 null。
 */
export function webBuildId(assetsDir: string): string | null {
  let names: string[];
  try {
    names = readdirSync(assetsDir, { recursive: true, encoding: "utf8" });
  } catch {
    return null;
  }
  return createHash("sha256").update(names.sort().join("\n")).digest("hex").slice(0, 16);
}

/** 读磁盘上的 JSON:没有 `build` 或不是字符串都当没有记录。 */
export function parseWebCacheState(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const { build } = value as { build?: unknown };
  return typeof build === "string" && build !== "" ? build : null;
}

function readBuild(stateFile: string): string | null {
  try {
    return parseWebCacheState(JSON.parse(readFileSync(stateFile, "utf8")));
  } catch {
    return null;
  }
}

/** `cleared`:清过了;`current`:还是上次清理时的构建;`skipped`:读不到构建,没动。 */
export type WebCachePrune = "cleared" | "current" | "skipped";

/**
 * 构建和上次清理时不同就调 `clear`,成功后记下新的标识。从没记过也清:装上这个功能之前攒下的旧缓存要清一次,
 * 新装的应用缓存是空的,清了也不费事。`clear` 失败时把错误抛给调用方、不记标识,下次启动再试。
 */
export async function pruneStaleWebCache(options: {
  readonly assetsDir: string;
  readonly stateFile: string;
  readonly clear: () => Promise<void>;
}): Promise<WebCachePrune> {
  const build = webBuildId(options.assetsDir);
  if (build === null) return "skipped";
  if (readBuild(options.stateFile) === build) return "current";
  await options.clear();
  try {
    writeFileSync(options.stateFile, JSON.stringify({ build }));
  } catch {
    // 写不进去(磁盘满、权限)只是下次启动再清一遍
  }
  return "cleared";
}
