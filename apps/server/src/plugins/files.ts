import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, relative, sep } from "node:path";

/** 插件来源不能用(不是目录、有指到外面的链接、太大……)。`message` 是英文原因,给人看。 */
export class PluginSourceError extends Error {
  override readonly name = "PluginSourceError";
}

export interface CopyLimits {
  readonly maxFiles: number;
  readonly maxBytes: number;
}

export const DEFAULT_COPY_LIMITS: CopyLimits = { maxFiles: 10_000, maxBytes: 200 * 1024 * 1024 };

/** `child` 解开链接后是不是在 `root` 里(含 root 自己)。两者都是 realpath。 */
export const isInside = (root: string, child: string): boolean => {
  const rel = relative(root, child);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !rel.startsWith(sep));
};

/**
 * 把插件目录复制成一份自包含的副本:根目录的 `.git` 不要;符号链接解开成真实内容
 * (指到插件根之外的拒绝,规范 §4.1);保留可执行位;socket、设备文件之类跳过。
 * 副本里因此只有普通文件和目录,之后的包含检查和哈希都不用再管链接。
 */
export function copyPluginTree(
  source: string,
  dest: string,
  limits: CopyLimits = DEFAULT_COPY_LIMITS,
): void {
  let root: string;
  try {
    root = realpathSync(source);
    if (!statSync(root).isDirectory()) throw new PluginSourceError(`Not a directory: ${source}`);
  } catch (error) {
    if (error instanceof PluginSourceError) throw error;
    throw new PluginSourceError(`Not a directory: ${source}`);
  }
  let files = 0;
  let bytes = 0;
  /** 正在复制的目录(解开后的路径):链接绕回祖先目录时停下,不无限递归。 */
  const active = new Set<string>();
  const copyDir = (from: string, to: string, display: string) => {
    active.add(from);
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from).sort()) {
      if (display === "" && entry === ".git") continue;
      const path = join(from, entry);
      const shown = display === "" ? entry : `${display}/${entry}`;
      let real = path;
      const link = lstatSync(path);
      if (link.isSymbolicLink()) {
        try {
          real = realpathSync(path);
        } catch {
          throw new PluginSourceError(`Broken symbolic link: ${shown}`);
        }
        if (!isInside(root, real))
          throw new PluginSourceError(`Symbolic link points outside the plugin: ${shown}`);
      }
      const info = statSync(real);
      if (info.isDirectory()) {
        if (active.has(real)) throw new PluginSourceError(`Symbolic link loop: ${shown}`);
        copyDir(real, join(to, entry), shown);
      } else if (info.isFile()) {
        files += 1;
        bytes += info.size;
        if (files > limits.maxFiles)
          throw new PluginSourceError(`The plugin has more than ${limits.maxFiles} files.`);
        if (bytes > limits.maxBytes)
          throw new PluginSourceError(
            `The plugin is larger than ${Math.round(limits.maxBytes / 1024 / 1024)} MB.`,
          );
        const target = join(to, entry);
        copyFileSync(real, target);
        // 可执行位照旧;副本只读,防止被意外改动(删的时候目录可写就能删)
        chmodSync(target, (info.mode & 0o111) | 0o444);
      }
    }
    active.delete(from);
  };
  copyDir(root, dest, "");
}

interface FileEntry {
  readonly path: string;
  readonly full: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly executable: boolean;
}

function listFiles(dir: string): FileEntry[] {
  const out: FileEntry[] = [];
  const walk = (from: string, prefix: string) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const full = join(from, entry.name);
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(full, path);
      else {
        // 副本里不该有链接;有了(被人改过)也按它指向的内容算,哈希会对不上
        const info = statSync(full, { throwIfNoEntry: false });
        if (info === undefined || !info.isFile()) {
          out.push({ path, full, size: -1, mtimeMs: 0, executable: false });
          continue;
        }
        out.push({
          path,
          full,
          size: info.size,
          mtimeMs: info.mtimeMs,
          executable: (info.mode & 0o111) !== 0,
        });
      }
    }
  };
  walk(dir, "");
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** 内容哈希:每个文件的相对路径、可执行位和内容的 sha256。只认内容,不认时间。 */
export function hashTree(dir: string): string {
  const hash = createHash("sha256");
  for (const file of listFiles(dir)) {
    const content =
      file.size < 0
        ? "<not a file>"
        : createHash("sha256").update(readFileSync(file.full)).digest("hex");
    hash.update(`${file.path}\0${file.executable ? "x" : "-"}\0${content}\n`);
  }
  return hash.digest("hex");
}

/** 只看文件名、大小、时间和权限的指纹:没变就不用重新读内容算哈希。 */
export function treeSignature(dir: string): string {
  const hash = createHash("sha256");
  for (const file of listFiles(dir))
    hash.update(`${file.path}\0${file.size}\0${file.mtimeMs}\0${file.executable ? "x" : "-"}\n`);
  return hash.digest("hex");
}
