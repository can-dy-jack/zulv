import type { ManagedWorktree } from "@zulv/contracts";
import { useEffect, useState } from "react";
import { connection } from "../state/runtime.ts";

/** 这个项目里能接着用的 worktree(线程还在用的、线程删掉后保留的);`enabled` 为 false 时不去读。 */
export function useReusableWorktrees(
  projectId: string,
  enabled: boolean,
): ReadonlyArray<ManagedWorktree> {
  const [items, setItems] = useState<ReadonlyArray<ManagedWorktree>>([]);
  useEffect(() => {
    setItems([]);
    if (!enabled) return;
    let live = true;
    connection.request("listWorktrees").then(
      (all) => live && setItems(all.filter((item) => item.projectId === projectId)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, enabled]);
  return items;
}
