import { createStore } from "@zulv/client-runtime/store";
import { useSyncExternalStore } from "react";

export type ToastTone = "default" | "success" | "info" | "warning" | "error";

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface ToastOptions {
  /** 同一个 id 再次弹出时原地更新,不叠新的;也用来 `toast.dismiss(id)`。 */
  readonly id?: string;
  readonly description?: string;
  /** 毫秒,`Infinity` = 手动关闭前一直在。默认 `DEFAULT_DURATION_MS`,错误默认 `Infinity`。 */
  readonly duration?: number;
  readonly action?: ToastAction;
}

export interface ToastItem {
  readonly id: string;
  readonly tone: ToastTone;
  readonly title: string;
  readonly description: string | undefined;
  readonly duration: number;
  readonly action: ToastAction | undefined;
  /** `false` = 正在退场,`EXIT_MS` 后移出列表。 */
  readonly open: boolean;
  /** 同一个 id 被更新过几次,用来让计时重新开始。 */
  readonly revision: number;
}

export const DEFAULT_DURATION_MS = 4000;
/** 关掉之后留在列表里的时间,要盖过 `Toast.tsx` 的退场动画。 */
export const EXIT_MS = 300;

/** 提示的状态和接口。应用里用下面导出的那一份,测试里自己建。 */
export function createToaster() {
  /** 按出现顺序,最新的在最后。 */
  const store = createStore<ReadonlyArray<ToastItem>>([]);
  const removals = new Map<string, ReturnType<typeof setTimeout>>();
  let nextId = 0;

  const show = (tone: ToastTone, title: string, options: ToastOptions = {}): string => {
    const id = options.id ?? `toast-${++nextId}`;
    // 退场途中又被弹出:取消移除,接着用同一条
    clearTimeout(removals.get(id));
    removals.delete(id);
    const item: Omit<ToastItem, "revision"> = {
      id,
      tone,
      title,
      description: options.description,
      duration: options.duration ?? (tone === "error" ? Infinity : DEFAULT_DURATION_MS),
      action: options.action,
      open: true,
    };
    store.setState((items) => {
      const previous = items.find((other) => other.id === id);
      return previous === undefined
        ? [...items, { ...item, revision: 0 }]
        : items.map((other) =>
            other === previous ? { ...item, revision: previous.revision + 1 } : other,
          );
    });
    return id;
  };

  /** 关掉一条(不给 id 就全部):先标记退场,动画放完再移出列表。 */
  const dismiss = (id?: string): void => {
    const closing = new Set(
      store
        .getState()
        .filter((item) => item.open && (id === undefined || item.id === id))
        .map((item) => item.id),
    );
    if (closing.size === 0) return;
    store.setState((items) =>
      items.map((item) => (closing.has(item.id) ? { ...item, open: false } : item)),
    );
    for (const closed of closing)
      removals.set(
        closed,
        setTimeout(() => {
          removals.delete(closed);
          store.setState((items) => items.filter((item) => item.id !== closed));
        }, EXIT_MS),
      );
  };

  const toast = Object.assign(
    (title: string, options?: ToastOptions) => show("default", title, options),
    {
      success: (title: string, options?: ToastOptions) => show("success", title, options),
      info: (title: string, options?: ToastOptions) => show("info", title, options),
      warning: (title: string, options?: ToastOptions) => show("warning", title, options),
      error: (title: string, options?: ToastOptions) => show("error", title, options),
      dismiss,
    },
  );

  return { store, toast };
}

export const { store: toastStore, toast } = createToaster();

const subscribe = (listener: () => void) => toastStore.subscribe(listener);
const getSnapshot = () => toastStore.getState();

export function useToasts(): ReadonlyArray<ToastItem> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
