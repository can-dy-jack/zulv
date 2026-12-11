import type { Project } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { applyShellItem, initialShellState } from "./shellStore.ts";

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
