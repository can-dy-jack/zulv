import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { createHistoryNavStore } from "./historyNav.ts";

function setup() {
  const history = createMemoryHistory({ initialEntries: ["/"] });
  return { history, nav: createHistoryNavStore(history) };
}

describe("history nav", () => {
  it("starts with nothing to go back or forward to", () => {
    expect(setup().nav.getSnapshot()).toEqual({ canGoBack: false, canGoForward: false });
  });

  it("can go back after a push, and forward after going back", () => {
    const { history, nav } = setup();
    history.push("/threads/a");
    expect(nav.getSnapshot()).toEqual({ canGoBack: true, canGoForward: false });
    history.back();
    expect(nav.getSnapshot()).toEqual({ canGoBack: false, canGoForward: true });
    history.forward();
    expect(nav.getSnapshot()).toEqual({ canGoBack: true, canGoForward: false });
  });

  it("drops the forward entries when pushing after going back", () => {
    const { history, nav } = setup();
    history.push("/threads/a");
    history.push("/threads/b");
    history.back();
    expect(nav.getSnapshot().canGoForward).toBe(true);
    history.push("/threads/c");
    expect(nav.getSnapshot()).toEqual({ canGoBack: true, canGoForward: false });
  });

  it("keeps forward available across a replace", () => {
    const { history, nav } = setup();
    history.push("/threads/a");
    history.back();
    history.replace("/threads/x");
    expect(nav.getSnapshot().canGoForward).toBe(true);
  });

  it("notifies subscribers only when the state changes", () => {
    const { history, nav } = setup();
    let calls = 0;
    nav.subscribe(() => calls++);
    history.push("/threads/a");
    history.replace("/threads/b");
    expect(calls).toBe(1);
  });
});
