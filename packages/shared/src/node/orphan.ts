import { execFileSync } from "node:child_process";

/** 当前进程的祖先进程 pid(不含 init),最多 `max` 层。 */
export function ancestorPids(max = 8): number[] {
  if (process.platform === "win32") return [process.ppid];
  const pids: number[] = [];
  let pid = process.ppid;
  while (pid > 1 && pids.length < max) {
    pids.push(pid);
    try {
      pid = Number(
        execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], {
          encoding: "utf8",
          windowsHide: true,
        }).trim(),
      );
    } catch {
      break;
    }
    if (!Number.isFinite(pid)) break;
  }
  return pids;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
}

/**
 * 启动时记下全部祖先;其中任何一个没了就回调。
 * 只看直接父进程不够:`vp run` 被强杀后,中间的 sh 还活着,直接父进程并没有变。
 * 返回取消函数。
 */
export function onAncestorGone(
  callback: () => void,
  intervalMs = 1000,
  /** 只盯最近的几层祖先;1 就是只看直接父进程(桌面壳拉起服务端时用,更远的祖先和它无关)。 */
  depth = 8,
): () => void {
  const watched = ancestorPids(depth);
  const parent = process.ppid;
  const timer = setInterval(() => {
    if (process.ppid !== parent || watched.some((pid) => !isAlive(pid))) {
      clearInterval(timer);
      callback();
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** `root` 的全部后代进程 pid(深的在前)。用于结束 shim/包装脚本拉起的真正的服务进程。 */
export function descendantPids(root: number): number[] {
  if (process.platform === "win32") return [];
  let table: string;
  try {
    table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", windowsHide: true });
  } catch {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid === undefined || ppid === undefined || !Number.isFinite(pid) || !Number.isFinite(ppid))
      continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const result: number[] = [];
  const visit = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      visit(child);
      result.push(child);
    }
  };
  visit(root);
  return result;
}
