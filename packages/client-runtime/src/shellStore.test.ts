import type { Project, ShellStreamItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { Connection, SubscriptionSpec } from "./connection.ts";
import { applyShellItem, createShellStore, initialShellState } from "./shellStore.ts";

const project = (id: string): Project => ({ id, name: id, rootPath: `/${id}`, isGit: false });

describe("applyShellItem", () => {
  it("replaces the project list on a projects item without touching the sequence", () => {
    const state = {
      ...initialShellState,
      sequence: 7,
      shell: { projects: [project("a")], threads: [] },
    };
    const next = applyShellItem(state, { kind: "projects", projects: [project("b")] });
    expect(next.shell.projects).toEqual([project("b")]);
    expect(next.sequence).toBe(7);
  });
});

describe("createShellStore.subscribeItems", () => {
  it("hands every item to listeners before the store updates, until unsubscribed", () => {
    let spec: SubscriptionSpec | undefined;
    const connection = {
      subscribe: (next: SubscriptionSpec) => {
        spec = next;
        return () => {};
      },
    } as unknown as Connection;
    const shell = createShellStore(connection);
    shell.start();
    const seen: Array<{ kind: string; sequence: number }> = [];
    const off = shell.subscribeItems((item) =>
      seen.push({ kind: item.kind, sequence: shell.store.getState().sequence }),
    );
    const snapshot: ShellStreamItem = {
      kind: "snapshot",
      snapshotSequence: 5,
      shell: { projects: [], threads: [] },
    };
    spec!.onItem(snapshot);
    expect(seen).toEqual([{ kind: "snapshot", sequence: 0 }]);
    expect(shell.store.getState().sequence).toBe(5);
    off();
    spec!.onItem({ kind: "projects", projects: [] });
    expect(seen).toHaveLength(1);
  });
});
