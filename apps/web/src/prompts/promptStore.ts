import type { PromptItem } from "@zulv/contracts";
import { useEffect, useSyncExternalStore } from "react";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { sortPrompts } from "./promptLibrary.ts";

interface PromptStoreState {
  readonly items: ReadonlyArray<PromptItem>;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly error: string | null;
}

let state: PromptStoreState = {
  items: [],
  loaded: false,
  loading: false,
  error: null,
};

let inflight: Promise<ReadonlyArray<PromptItem>> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<PromptStoreState>): void {
  state = { ...state, ...patch };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): PromptStoreState {
  return state;
}

export async function refreshPrompts(): Promise<ReadonlyArray<PromptItem>> {
  if (inflight !== null) return inflight;
  setState({ loading: true, error: null });
  const request = connection
    .request("listPrompts")
    .then((items) => {
      const sorted = sortPrompts(items);
      setState({ items: sorted, loaded: true, loading: false, error: null });
      return sorted;
    })
    .catch((error: unknown) => {
      setState({
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    })
    .finally(() => {
      inflight = null;
    });
  inflight = request;
  return request;
}

export async function createPromptItem(input: {
  readonly title?: string;
  readonly content: string;
  readonly groupName?: string;
  readonly tags?: ReadonlyArray<string>;
  readonly pinned?: boolean;
}): Promise<PromptItem> {
  const created = await connection.request("createPrompt", input);
  setState({
    items: sortPrompts([created, ...state.items.filter((item) => item.id !== created.id)]),
    loaded: true,
    error: null,
  });
  return created;
}

export async function updatePromptItem(input: {
  readonly id: string;
  readonly title?: string;
  readonly content?: string;
  readonly groupName?: string;
  readonly tags?: ReadonlyArray<string>;
  readonly pinned?: boolean;
}): Promise<PromptItem> {
  const updated = await connection.request("updatePrompt", input);
  setState({
    items: sortPrompts(state.items.map((item) => (item.id === updated.id ? updated : item))),
    error: null,
  });
  return updated;
}

export async function deletePromptItem(id: string): Promise<void> {
  await connection.request("deletePrompt", { id });
  setState({
    items: state.items.filter((item) => item.id !== id),
    error: null,
  });
}

export async function recordPromptUseItem(id: string): Promise<PromptItem | null> {
  const updated = await connection.request("recordPromptUse", { id });
  if (updated !== null) {
    setState({
      items: sortPrompts(state.items.map((item) => (item.id === updated.id ? updated : item))),
    });
  }
  return updated;
}

export async function renamePromptGroupItem(from: string, to: string): Promise<number> {
  const fromTrimmed = from.trim();
  const toTrimmed = to.trim();
  const result = await connection.request("renamePromptGroup", {
    from: fromTrimmed,
    to: toTrimmed,
  });
  setState({
    items: sortPrompts(
      state.items.map((item) =>
        item.groupName === fromTrimmed ? { ...item, groupName: toTrimmed } : item,
      ),
    ),
    error: null,
  });
  return result.updated;
}

export async function clearPromptGroupItem(name: string): Promise<number> {
  const trimmed = name.trim();
  const result = await connection.request("clearPromptGroup", { name: trimmed });
  setState({
    items: sortPrompts(
      state.items.map((item) => (item.groupName === trimmed ? { ...item, groupName: "" } : item)),
    ),
    error: null,
  });
  return result.updated;
}

/** 浮层打开时自动加载或刷新，连接恢复后保持最新。 */
export function usePromptLibrary(active: boolean) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const status = useConnectionStatus();

  useEffect(() => {
    if (!active || status !== "open") return;
    void refreshPrompts().catch(() => {});
  }, [active, status]);

  return {
    ...snapshot,
    refresh: refreshPrompts,
    create: createPromptItem,
    update: updatePromptItem,
    remove: deletePromptItem,
    recordUse: recordPromptUseItem,
    renameGroup: renamePromptGroupItem,
    clearGroup: clearPromptGroupItem,
  };
}
