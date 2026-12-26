import type { Store } from "@zulv/client-runtime/store";
import type { Scope } from "@zulv/contracts";
import { useMemo, useSyncExternalStore } from "react";
import { connection, shell } from "./runtime.ts";

export function useStore<S>(store: Store<S>): S {
  return useSyncExternalStore(store.subscribe, store.getState);
}

/** 现有的项目。只订阅项目列表,线程的变化不会引起重渲染。 */
export function useProjects() {
  return useSyncExternalStore(shell.store.subscribe, () => shell.store.getState().shell.projects);
}

export function useConnectionStatus() {
  return useSyncExternalStore(connection.subscribeStatus, connection.getStatus);
}

export const newId = (): string => crypto.randomUUID();

export function useServerInfo() {
  return useSyncExternalStore(connection.subscribeStatus, connection.getServerInfo);
}

/** 当前连接拥有的权限;还没连上时为空(什么都做不了)。 */
export function useScopes(): ReadonlySet<Scope> {
  const info = useServerInfo();
  return useMemo(() => new Set(info?.scopes ?? []), [info]);
}

export function useAuthError() {
  return useSyncExternalStore(connection.subscribeStatus, connection.getAuthError);
}
