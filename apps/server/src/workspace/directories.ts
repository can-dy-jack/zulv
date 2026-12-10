import type { DirectoryEntry, DirectoryListing } from "@zulv/contracts";
import { existsSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { RpcError } from "../errors.ts";
import { ref } from "../messages.ts";

/** 一个目录最多返回的子目录数;超出的部分不返回,界面提示"还有更多"。 */
export const MAX_DIRECTORY_ENTRIES = 1000;

/** `~` 和 `~/…` 展开成主目录;其他路径原样返回。 */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith(`~${sep}`)) return join(homedir(), path.slice(2));
  return path;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** 列出 `path`(默认主目录)下的子目录,含指向目录的符号链接。 */
export async function listDirectory(path?: string): Promise<DirectoryListing> {
  const requested = path === undefined || path.trim() === "" ? homedir() : expandHome(path.trim());
  let dir: string;
  try {
    dir = await realpath(resolve(requested));
    if (!(await isDirectory(dir))) throw new Error("not a directory");
  } catch {
    throw new RpcError("invalid", ref("directory.notFound", { path: requested }));
  }

  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch {
    throw new RpcError("invalid", ref("directory.unreadable", { path: dir }));
  }
  const names = (
    await Promise.all(
      dirents.map(async (dirent) =>
        dirent.isDirectory() ||
        (dirent.isSymbolicLink() && (await isDirectory(join(dir, dirent.name))))
          ? dirent.name
          : null,
      ),
    )
  )
    .filter((name): name is string => name !== null)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

  const entries: DirectoryEntry[] = names.slice(0, MAX_DIRECTORY_ENTRIES).map((name) => {
    const entryPath = join(dir, name);
    return { name, path: entryPath, isGit: existsSync(join(entryPath, ".git")) };
  });
  const parent = dirname(dir);
  return {
    path: dir,
    parent: parent === dir ? null : parent,
    home: homedir(),
    separator: sep === "\\" ? "\\" : "/",
    entries,
    truncated: names.length > MAX_DIRECTORY_ENTRIES,
  };
}
