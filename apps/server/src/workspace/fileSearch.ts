import { isScratchProject, type WorkspaceEntry } from "@zulv/contracts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "../persistence/db.ts";
import { getThread } from "../orchestration/projection.ts";
import { listKiroSpecFiles } from "../specs/specFiles.ts";
import { getProject } from "./projects.ts";

/** 一个目录最多收这么多条;再多的不进索引,结果标成 truncated。 */
export const MAX_INDEX_ENTRIES = 25_000;
/** 输入框里 `@` 每次最多给这么多条。 */
export const MAX_SEARCH_RESULTS = 80;
/** 索引在这段时间内直接复用;过了再重新列(git ls-files 很快,够用,不用监听文件变化)。 */
const INDEX_TTL_MS = 15_000;
const GIT_TIMEOUT_MS = 10_000;
/** 不是 Git 仓库时自己遍历:这些目录不进去。 */
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules"]);

export interface WorkspaceIndex {
  readonly entries: ReadonlyArray<WorkspaceEntry>;
  readonly truncated: boolean;
}

/** 文件路径补上它们的上级目录(目录排在它下面的文件前面,保持首次出现的顺序)。 */
export function withDirectories(files: ReadonlyArray<string>): WorkspaceEntry[] {
  const seen = new Set<string>();
  const entries: WorkspaceEntry[] = [];
  for (const file of files) {
    const parts = file.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const directory = parts.slice(0, depth).join("/");
      if (seen.has(directory)) continue;
      seen.add(directory);
      entries.push({ path: directory, kind: "directory" });
    }
    if (!seen.has(file)) {
      seen.add(file);
      entries.push({ path: file, kind: "file" });
    }
  }
  return entries;
}

/** Git 仓库:跟踪的加上没被忽略的未跟踪文件,路径相对 `cwd`(子目录只列它下面的)。不是仓库返回 null。 */
function gitFiles(cwd: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd, maxBuffer: 64 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, windowsHide: true },
      (error, stdout) =>
        resolve(error === null ? stdout.split("\0").filter((path) => path !== "") : null),
    );
  });
}

/** 不是 Git 仓库:广度优先遍历,跳过 `.git`、`node_modules`,不跟符号链接,最多 `limit` 条。 */
async function walkFiles(cwd: string, limit: number): Promise<string[]> {
  const files: string[] = [];
  const queue = [""];
  while (queue.length > 0 && files.length < limit) {
    const directory = queue.shift()!;
    let dirents;
    try {
      dirents = await readdir(join(cwd, directory), { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of dirents) {
      const path = directory === "" ? dirent.name : `${directory}/${dirent.name}`;
      if (dirent.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(dirent.name)) queue.push(path);
      } else if (dirent.isFile()) files.push(path);
      if (files.length >= limit) break;
    }
  }
  return files;
}

export async function buildWorkspaceIndex(cwd: string): Promise<WorkspaceIndex> {
  const files = (await gitFiles(cwd)) ?? (await walkFiles(cwd, MAX_INDEX_ENTRIES + 1));
  // Kiro spec 文件通常被 gitignore,git ls-files 拿不到,单独扫 `.kiro/specs/` 并入索引。
  // 已经在 git 索引里的(没被 ignore 时)去重。
  const specFiles = await listKiroSpecFiles(cwd);
  const fileSet = new Set(files);
  const extraSpecs = specFiles.filter((path) => !fileSet.has(path));
  const allFiles = extraSpecs.length === 0 ? files : [...files, ...extraSpecs];
  const entries = withDirectories(allFiles);
  return {
    entries: entries.slice(0, MAX_INDEX_ENTRIES),
    truncated: entries.length > MAX_INDEX_ENTRIES,
  };
}

/** 子序列匹配的分数(越小越好)。 */
function subsequenceScore(value: string, query: string): number | null {
  let queryIndex = 0;
  let first = -1;
  let previous = -1;
  let gaps = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== query[queryIndex]) continue;
    if (first === -1) first = index;
    if (previous !== -1) gaps += index - previous - 1;
    previous = index;
    queryIndex += 1;
    if (queryIndex === query.length) {
      const span = index - first + 1 - query.length;
      return first * 2 + gaps * 3 + span + Math.min(64, value.length - query.length);
    }
  }
  return null;
}

const basenameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * 一条路径对查询的分数(越小越好),不匹配是 null。查询里没有 `/` 时先看文件名(相等 < 开头 < 包含),
 * 再看整条路径(包含 < 子序列);有 `/` 就只按整条路径比。同一档里越浅、越短越靠前。
 */
export function scoreEntry(path: string, query: string): number | null {
  const lowerPath = path.toLowerCase();
  const depth = path.split("/").length - 1;
  const penalty = Math.min(64, lowerPath.length - query.length) + depth * 4;
  if (!query.includes("/")) {
    const name = basenameOf(lowerPath);
    if (name === query) return depth;
    if (name.startsWith(query)) return 100 + penalty;
    const inName = name.indexOf(query);
    if (inName !== -1) return 200 + inName * 2 + penalty;
  }
  const inPath = lowerPath.indexOf(query);
  if (inPath !== -1) return 300 + inPath + penalty;
  const fuzzy = subsequenceScore(lowerPath, query);
  return fuzzy === null ? null : 1000 + fuzzy;
}

/**
 * 按查询挑出最多 `limit` 条:空查询给最上面一层(点开头的排最后,其余目录在前,按名字);否则按 `scoreEntry` 排,
 * 同分时目录在前,再按路径。
 */
export function searchWorkspaceIndex(
  index: WorkspaceIndex,
  rawQuery: string,
  limit = MAX_SEARCH_RESULTS,
): { readonly entries: WorkspaceEntry[]; readonly truncated: boolean } {
  const query = rawQuery
    .trim()
    .replace(/^\.\/+/, "")
    .toLowerCase();
  const byKind = (a: WorkspaceEntry, b: WorkspaceEntry) =>
    a.kind === b.kind ? 0 : a.kind === "directory" ? -1 : 1;
  if (query === "") {
    const hidden = (entry: WorkspaceEntry) => (entry.path.startsWith(".") ? 1 : 0);
    const top = index.entries
      .filter((entry) => !entry.path.includes("/"))
      .sort((a, b) => hidden(a) - hidden(b) || byKind(a, b) || a.path.localeCompare(b.path));
    return { entries: top.slice(0, limit), truncated: index.truncated || top.length > limit };
  }
  const ranked = index.entries
    .flatMap((entry) => {
      const score = scoreEntry(entry.path, query);
      return score === null ? [] : [{ entry, score }];
    })
    .sort(
      (a, b) =>
        a.score - b.score || byKind(a.entry, b.entry) || a.entry.path.localeCompare(b.entry.path),
    );
  return {
    entries: ranked.slice(0, limit).map((item) => item.entry),
    truncated: index.truncated || ranked.length > limit,
  };
}

/** 文件区一个目录最多给这么多条。 */
export const MAX_DIRECTORY_ENTRIES = 2000;

/**
 * 索引里某个目录的直接子项(`directory` 相对工作目录,"" 是根):目录在前,名字自然排序,
 * 点开头的排最后。超过 `limit` 或索引本身没收全就标 truncated。
 */
export function listIndexDirectory(
  index: WorkspaceIndex,
  rawDirectory: string,
  limit = MAX_DIRECTORY_ENTRIES,
): { readonly entries: WorkspaceEntry[]; readonly truncated: boolean } {
  const directory = rawDirectory
    .replaceAll("\\", "/")
    .replace(/^(\.\/+)+/, "")
    .replace(/^\/+|\/+$/g, "");
  if (directory.split("/").includes("..")) return { entries: [], truncated: false };
  const prefix = directory === "" ? "" : `${directory}/`;
  const nameOf = (entry: WorkspaceEntry) => entry.path.slice(prefix.length);
  const hidden = (entry: WorkspaceEntry) => (nameOf(entry).startsWith(".") ? 1 : 0);
  const children = index.entries
    .filter((entry) => entry.path.startsWith(prefix) && !nameOf(entry).includes("/"))
    .filter((entry) => nameOf(entry) !== "")
    .sort(
      (a, b) =>
        hidden(a) - hidden(b) ||
        (a.kind === b.kind ? 0 : a.kind === "directory" ? -1 : 1) ||
        nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true, sensitivity: "base" }),
    );
  return {
    entries: children.slice(0, limit),
    truncated: index.truncated || children.length > limit,
  };
}

/**
 * `@` 搜哪个目录:线程的 cwd(已经建好时);worktree 还没建就搜项目目录(内容就是它切出来的起点,
 * 相对路径一样);"无项目"只搜线程自己的子目录,新对话里没有可搜的(null)。
 */
export function workspaceSearchCwd(db: Db, projectId: string, threadId?: string): string | null {
  const thread = threadId === undefined ? null : getThread(db, threadId);
  if (thread !== null && thread.projectId === projectId && existsSync(thread.cwd))
    return thread.cwd;
  if (isScratchProject({ id: projectId })) return null;
  const root = getProject(db, projectId)?.rootPath;
  return root !== undefined && existsSync(root) ? root : null;
}

/** 按目录缓存索引:`INDEX_TTL_MS` 内复用,同一目录同时只建一次。 */
export function createWorkspaceFileSearch() {
  const indexes = new Map<string, { readonly builtAt: number; readonly index: WorkspaceIndex }>();
  const building = new Map<string, Promise<WorkspaceIndex>>();
  async function indexOf(cwd: string): Promise<WorkspaceIndex> {
    const cached = indexes.get(cwd);
    if (cached !== undefined && Date.now() - cached.builtAt < INDEX_TTL_MS) return cached.index;
    let pending = building.get(cwd);
    if (pending === undefined) {
      pending = buildWorkspaceIndex(cwd)
        .then((index) => {
          indexes.set(cwd, { builtAt: Date.now(), index });
          return index;
        })
        .finally(() => building.delete(cwd));
      building.set(cwd, pending);
    }
    return pending;
  }
  return {
    async search(cwd: string, query: string, limit?: number) {
      return searchWorkspaceIndex(await indexOf(cwd), query, limit);
    },
    async list(cwd: string, directory: string, refresh = false) {
      if (refresh) indexes.delete(cwd);
      return listIndexDirectory(await indexOf(cwd), directory);
    },
  };
}
