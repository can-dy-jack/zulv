/** 进程树(`ps` 的输出解析):端口探测和 agent 进程列表共用。 */

/** `ps -A -o pid=,ppid=` → 父进程 → 子进程们。 */
export function parsePsTree(output: string): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (const line of output.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (
      pid === undefined ||
      ppid === undefined ||
      !Number.isInteger(pid) ||
      !Number.isInteger(ppid)
    )
      continue;
    const list = children.get(ppid) ?? [];
    list.push(pid);
    children.set(ppid, list);
  }
  return children;
}

/** 这些进程连同全部子孙进程。 */
export function descendants(
  tree: ReadonlyMap<number, ReadonlyArray<number>>,
  roots: Iterable<number>,
): Set<number> {
  const seen = new Set<number>();
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    queue.push(...(tree.get(pid) ?? []));
  }
  return seen;
}
