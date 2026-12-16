import type { ManagedWorktree } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";

/** 这个项目里能接着用的 worktree(线程还在用的、线程删掉后保留的);`enabled` 为 false 时不去读。 */
export function useReusableWorktrees(projectId: string, enabled: boolean) {
  const [items, setItems] = useState<ReadonlyArray<ManagedWorktree>>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    setLoading(true);
    setError(null);
    let live = true;
    connection.request("listWorktrees").then(
      (all) => {
        if (!live) return;
        setItems(
          all
            .filter((item) => item.projectId === projectId)
            .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)),
        );
        setLoading(false);
      },
      (reason: unknown) => {
        if (!live) return;
        setError(errorText(reason));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, enabled, revision]);
  return { items, error, loading, reload };
}
