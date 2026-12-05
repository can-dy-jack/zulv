import type { Store } from "@zulv/client-runtime/store";
import { useSyncExternalStore } from "react";
import { connection } from "./runtime.ts";

export function useStore<S>(store: Store<S>): S {
  return useSyncExternalStore(store.subscribe, store.getState);
}

export function useConnectionStatus() {
  return useSyncExternalStore(connection.subscribeStatus, connection.getStatus);
}

export const newId = (): string => crypto.randomUUID();

export function useServerInfo() {
  return useSyncExternalStore(connection.subscribeStatus, connection.getServerInfo);
}

export function useAuthError() {
  return useSyncExternalStore(connection.subscribeStatus, connection.getAuthError);
}
