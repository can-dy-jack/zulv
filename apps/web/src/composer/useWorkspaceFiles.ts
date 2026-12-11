import type { WorkspaceEntry } from "@zulv/contracts";
import { useEffect, useState } from "react";
import { connection } from "../state/runtime.ts";

export interface FilesTarget {
  readonly projectId: string;
  /** 已经有线程时带上:搜它的工作目录(worktree)。 */
  readonly threadId?: string;
}

/** 照 Dispatch:停下打字 120ms 再搜。 */
const DEBOUNCE_MS = 120;

/**
 * `@` 列表里的文件和文件夹。`active`(列表开着)时按 `query` 去服务端搜;新结果回来之前先显示
 * 同一个目录上次的结果,`loading` 是这次的还没回来。
 */
export function useWorkspaceFiles(
  target: FilesTarget | null,
  query: string,
  active: boolean,
): {
  readonly entries: ReadonlyArray<WorkspaceEntry>;
  readonly loading: boolean;
} {
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const scope = target === null ? null : `${target.projectId}\0${target.threadId ?? ""}`;
  const key = !active || scope === null ? null : `${scope}\0${debounced.trim()}`;
  const [result, setResult] = useState<{
    readonly key: string;
    readonly scope: string;
    readonly entries: ReadonlyArray<WorkspaceEntry>;
  } | null>(null);
  useEffect(() => {
    if (key === null || scope === null || target === null) return;
    let live = true;
    connection
      .request("searchWorkspaceFiles", {
        projectId: target.projectId,
        ...(target.threadId === undefined ? {} : { threadId: target.threadId }),
        query: debounced.trim().slice(0, 256),
      })
      .then(
        ({ entries }) => live && setResult({ key, scope, entries }),
        () => live && setResult({ key, scope, entries: [] }),
      );
    return () => {
      live = false;
    };
    // target 和 debounced 的内容都在 key 里
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const sameScope = result !== null && result.scope === scope;
  return {
    entries: sameScope ? result.entries : [],
    loading: active && (result?.key !== key || debounced !== query),
  };
}
