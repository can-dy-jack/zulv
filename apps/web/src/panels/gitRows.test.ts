import type { GitFileStatus } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { commitMode, groupFiles, splitPath, statusLetter } from "./gitRows.ts";

const file = (overrides: Partial<GitFileStatus> & { path: string }): GitFileStatus => ({
  staged: null,
  unstaged: null,
  ...overrides,
});

describe("groupFiles", () => {
  it("puts a file that is staged and modified again into both sections", () => {
    const rows = groupFiles([
      file({ path: "a.ts", staged: "modified", unstaged: "modified" }),
      file({ path: "b.ts", unstaged: "untracked" }),
      file({ path: "c.ts", staged: "renamed", origPath: "old.ts" }),
      file({ path: "d.ts", unstaged: "conflicted" }),
    ]);
    expect(rows.staged.map((row) => [row.path, row.kind, row.diff])).toEqual([
      ["a.ts", "modified", "staged"],
      ["c.ts", "renamed", "staged"],
    ]);
    expect(rows.staged[1]!.origPath).toBe("old.ts");
    expect(rows.unstaged.map((row) => [row.path, row.diff])).toEqual([
      ["a.ts", "unstaged"],
      ["b.ts", "untracked"],
    ]);
    expect(rows.conflicted.map((row) => row.path)).toEqual(["d.ts"]);
    expect(new Set([...rows.staged, ...rows.unstaged].map((row) => row.key)).size).toBe(4);
  });

  it("decides what the commit button does", () => {
    expect(commitMode(groupFiles([]))).toBe("none");
    expect(commitMode(groupFiles([file({ path: "a", unstaged: "modified" })]))).toBe("all");
    expect(commitMode(groupFiles([file({ path: "a", staged: "added" })]))).toBe("staged");
  });
});

describe("path helpers", () => {
  it("splits files and untracked directories", () => {
    expect(splitPath("src/a/b.ts")).toEqual({ dir: "src/a/", name: "b.ts" });
    expect(splitPath("b.ts")).toEqual({ dir: "", name: "b.ts" });
    expect(splitPath("src/dir/")).toEqual({ dir: "src/", name: "dir/" });
    expect(statusLetter("untracked")).toBe("U");
  });
});
