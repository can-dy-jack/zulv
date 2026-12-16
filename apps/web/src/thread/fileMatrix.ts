import type { FileDiff } from "../panels/diffModel.ts";

export interface FileRow {
  readonly path: string;
  /** 每个方案对这个文件的改动(和方案顺序一一对应);没碰它就是 null。 */
  readonly perAttempt: ReadonlyArray<FileDiff | null>;
  /** 有几个方案改了它。 */
  readonly touched: number;
}

/**
 * 把几个方案各自的整分支 diff 排成"文件 × 方案"的表:被越多方案改动的文件越靠前(最该比较的),
 * 同样多的按路径排。重命名的文件按新路径算。
 */
export function fileMatrix(attempts: ReadonlyArray<ReadonlyArray<FileDiff>>): FileRow[] {
  const byPath = new Map<string, Array<FileDiff | null>>();
  attempts.forEach((files, index) => {
    for (const file of files) {
      const row = byPath.get(file.path) ?? attempts.map(() => null);
      row[index] = file;
      byPath.set(file.path, row);
    }
  });
  return [...byPath.entries()]
    .map(([path, perAttempt]) => ({
      path,
      perAttempt,
      touched: perAttempt.filter((file) => file !== null).length,
    }))
    .toSorted((a, b) => b.touched - a.touched || a.path.localeCompare(b.path));
}
