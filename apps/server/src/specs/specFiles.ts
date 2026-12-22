import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** Kiro spec 文件目录(相对工作目录)。通常被 gitignore,需要单独扫描。 */
export const KIRO_SPECS_DIR = ".kiro/specs";

/** 一个 spec 目录下最多列这么多文件,防止异常目录撑爆。 */
const MAX_FILES_PER_SPEC = 50;
/** 最多列这么多个 spec 目录。 */
const MAX_SPECS = 200;

/**
 * 列出工作目录下 `.kiro/specs/` 里的所有文件(相对工作目录的路径)。
 * 这个目录通常被 gitignore,git ls-files 拿不到,所以单独扫磁盘。
 * 目录不存在或读不出就返回空数组——不影响正常的文件索引。
 */
export async function listKiroSpecFiles(cwd: string): Promise<string[]> {
  const specsRoot = join(cwd, KIRO_SPECS_DIR);
  if (!existsSync(specsRoot)) return [];
  const files: string[] = [];
  let specEntries;
  try {
    specEntries = await readdir(specsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  specEntries.sort((a, b) => a.name.localeCompare(b.name));
  for (const specEntry of specEntries) {
    if (files.length >= MAX_SPECS * MAX_FILES_PER_SPEC) break;
    if (!specEntry.isDirectory()) continue;
    const specDir = join(specsRoot, specEntry.name);
    let specFiles;
    try {
      specFiles = await readdir(specDir, { withFileTypes: true });
    } catch {
      continue;
    }
    specFiles.sort((a, b) => a.name.localeCompare(b.name));
    let count = 0;
    for (const file of specFiles) {
      if (count >= MAX_FILES_PER_SPEC) break;
      if (!file.isFile()) continue;
      files.push(`${KIRO_SPECS_DIR}/${specEntry.name}/${file.name}`);
      count += 1;
    }
  }
  return files;
}
