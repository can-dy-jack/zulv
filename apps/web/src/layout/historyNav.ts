import { useRouter, type RouterHistory } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

export interface HistoryNav {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

interface HistoryNavStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => HistoryNav;
}

/**
 * 浏览器没有"能否前进"的 API,TanStack 的 history 也只提供 canGoBack。
 * 每个历史记录的 state 里带有序号(`__TSR_index`),这里记下走到过的最大序号:
 * 当前序号比它小就说明前面还有记录;PUSH 会丢掉前面的记录,所以 PUSH 时重置。
 * 刷新页面后最大序号只能从当前位置重新算起,所以刷新后"前进"会暂时不可用(宁可少亮,不会误亮)。
 */
export function createHistoryNavStore(history: RouterHistory): HistoryNavStore {
  const index = () => history.location.state.__TSR_index;
  const listeners = new Set<() => void>();
  let furthest = index();
  const compute = (): HistoryNav => ({
    canGoBack: history.canGoBack(),
    canGoForward: index() < furthest,
  });
  let snapshot = compute();

  history.subscribe(({ action }) => {
    furthest = action.type === "PUSH" ? index() : Math.max(furthest, index());
    const next = compute();
    if (next.canGoBack === snapshot.canGoBack && next.canGoForward === snapshot.canGoForward)
      return;
    snapshot = next;
    for (const listener of listeners) listener();
  });

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
  };
}

const stores = new WeakMap<RouterHistory, HistoryNavStore>();

export function useHistoryNav(): HistoryNav & { back: () => void; forward: () => void } {
  const { history } = useRouter();
  let store = stores.get(history);
  if (store === undefined) {
    store = createHistoryNavStore(history);
    stores.set(history, store);
  }
  const nav = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { ...nav, back: () => history.back(), forward: () => history.forward() };
}
