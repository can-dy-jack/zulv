import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createToaster, DEFAULT_DURATION_MS, EXIT_MS } from "./toastStore.ts";

describe("toast store", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const titles = (items: ReadonlyArray<{ title: string; open: boolean }>) =>
    items.map((item) => (item.open ? item.title : `${item.title} (closing)`));

  it("appends toasts and keeps errors until dismissed", () => {
    const { store, toast } = createToaster();
    toast("a");
    toast.success("b");
    toast.error("c");
    expect(store.getState().map((item) => [item.title, item.tone, item.duration])).toEqual([
      ["a", "default", DEFAULT_DURATION_MS],
      ["b", "success", DEFAULT_DURATION_MS],
      ["c", "error", Infinity],
    ]);
  });

  it("updates a toast with the same id in place", () => {
    const { store, toast } = createToaster();
    toast.error("failed", { id: "pin" });
    toast("other");
    toast.error("failed again", { id: "pin", description: "offline" });
    expect(titles(store.getState())).toEqual(["failed again", "other"]);
    expect(store.getState()[0]?.description).toBe("offline");
    expect(store.getState().map((item) => item.revision)).toEqual([1, 0]);
  });

  it("removes a dismissed toast after the exit animation", () => {
    const { store, toast } = createToaster();
    const id = toast("a");
    toast("b");
    toast.dismiss(id);
    expect(titles(store.getState())).toEqual(["a (closing)", "b"]);
    vi.advanceTimersByTime(EXIT_MS);
    expect(titles(store.getState())).toEqual(["b"]);
  });

  it("keeps a toast that is shown again while closing", () => {
    const { store, toast } = createToaster();
    toast("a", { id: "x" });
    toast.dismiss("x");
    toast("a2", { id: "x" });
    vi.advanceTimersByTime(EXIT_MS * 2);
    expect(titles(store.getState())).toEqual(["a2"]);
  });

  it("dismisses everything without an id and ignores unknown ids", () => {
    const { store, toast } = createToaster();
    toast("a");
    toast("b");
    const before = store.getState();
    toast.dismiss("nope");
    expect(store.getState()).toBe(before);
    toast.dismiss();
    vi.advanceTimersByTime(EXIT_MS);
    expect(store.getState()).toEqual([]);
  });
});
