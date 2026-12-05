import type { StoredEvent } from "./eventLog.ts";

export type EventListener = (stored: StoredEvent) => void;

/** 进程内发布订阅。只在事务提交之后被调用。键是 threadId 或 "*"。 */
export function createBus() {
  const listeners = new Map<string, Set<EventListener>>();
  const effectListeners = new Set<() => void>();

  const call = <A extends unknown[]>(fn: (...args: A) => void, ...args: A) => {
    try {
      fn(...args);
    } catch (error) {
      console.error("bus listener failed", error);
    }
  };

  return {
    publish(stored: ReadonlyArray<StoredEvent>): void {
      for (const item of stored) {
        for (const key of [item.event.threadId, "*"]) {
          for (const listener of [...(listeners.get(key) ?? [])]) call(listener, item);
        }
      }
    },
    on(key: string, listener: EventListener): () => void {
      let set = listeners.get(key);
      if (set === undefined) listeners.set(key, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(key);
      };
    },
    /** 有新副作用入队时通知 worker。 */
    notifyEffects(): void {
      for (const listener of [...effectListeners]) call(listener);
    },
    onEffects(listener: () => void): () => void {
      effectListeners.add(listener);
      return () => effectListeners.delete(listener);
    },
  };
}

export type Bus = ReturnType<typeof createBus>;
