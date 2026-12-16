import { cp, mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";

const MAX_ENTRIES = 50;

export interface CopyResult {
  readonly copied: string[];
  /** 不存在、不合法(绝对路径、跳出项目目录)或复制失败的条目。 */
  readonly skipped: string[];
}

/** 一行一个相对路径,空行和 `#` 开头的行忽略。 */
export function parseCopyList(spec: string): string[] {
  return spec
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .slice(0, MAX_ENTRIES);
}

/**
 * 新建 worktree 时,把项目目录里被 .gitignore 的东西(`.env`、本地配置)复制过去。
 * 只认项目目录之内的相对路径(解开符号链接后也得在里面),不碰 `.git`,目标里已有的文件不覆盖。
 * 缺的、不合法的跳过,不挡住创建。
 */
export async function copyIntoWorktree(
  projectRoot: string,
  destRoot: string,
  spec: string,
): Promise<CopyResult> {
  const copied: string[] = [];
  const skipped: string[] = [];
  const root = await realpath(projectRoot);
  for (const entry of parseCopyList(spec)) {
    const relative = normalize(entry.replaceAll("\\", "/"));
    const parts = relative.split(sep);
    if (
      isAbsolute(entry) ||
      entry.includes("\0") ||
      parts.includes("..") ||
      parts.includes(".git") ||
      relative === "."
    ) {
      skipped.push(entry);
      continue;
    }
    try {
      const source = await realpath(join(projectRoot, relative));
      if (!source.startsWith(root + sep)) {
        skipped.push(entry);
        continue;
      }
      const target = join(destRoot, relative);
      await mkdir(dirname(target), { recursive: true });
      await cp(source, target, { recursive: true, force: false, errorOnExist: false });
      copied.push(entry);
    } catch {
      skipped.push(entry);
    }
  }
  return { copied, skipped };
}
