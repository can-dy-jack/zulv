import { lstatSync, mkdirSync, readdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * 影子主目录:凭据位置只认 `HOME` 的 CLI(Kiro)分账号时要换掉整个主目录,这里把真主目录的条目软链
 * 过去,agent 跑的命令照样找得到 git、SSH、各种工具的配置;只有要隔开的那几条路径不链。
 * 只新增和清理指向真主目录的软链,影子目录里已有的真实文件一律不动。
 */

const statOf = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** 软链指向的绝对路径;不是软链(或不存在)是 null。 */
export function readSymlinkTarget(linkPath: string): string | null {
  try {
    if (!lstatSync(linkPath).isSymbolicLink()) return null;
    return resolve(dirname(linkPath), readlinkSync(linkPath));
  } catch {
    return null;
  }
}

/** 目标位置空着才建软链;建不了(权限)就跳过,不挡启动。 */
export function linkIfAbsent(from: string, to: string): void {
  if (statOf(to) !== undefined) return;
  try {
    symlinkSync(from, to);
  } catch {
    // 少这一条软链只影响对应的工具
  }
}

/** `isolated` 是相对主目录的路径(按段给):到最后一段的整个不链,中间的段建成真目录再往下链。 */
export function mirrorHome(
  source: string,
  target: string,
  isolated: ReadonlyArray<ReadonlyArray<string>>,
): void {
  mkdirSync(target, { recursive: true });
  let names: string[];
  try {
    names = readdirSync(source);
  } catch {
    return;
  }
  for (const name of names) {
    const from = join(source, name);
    const to = join(target, name);
    const inside = isolated.filter((path) => path[0] === name);
    if (inside.length === 0) {
      linkIfAbsent(from, to);
      continue;
    }
    if (inside.some((path) => path.length === 1)) continue;
    // 以前整个链过来、现在里面有要隔开的:拆成真目录
    if (readSymlinkTarget(to) === from) unlinkSync(to);
    if (statOf(from)?.isDirectory() === true)
      mirrorHome(
        from,
        to,
        inside.map((path) => path.slice(1)),
      );
  }
  for (const name of readdirSync(target)) {
    const to = join(target, name);
    const from = join(source, name);
    if (readSymlinkTarget(to) === from && statOf(from) === undefined) unlinkSync(to);
  }
}
