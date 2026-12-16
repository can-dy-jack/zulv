import type { GitFileStatus } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { commitMode, gitFileMarks, groupFiles, splitPath, statusLetter } from "./gitRows.ts";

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

describe("gitFileMarks", () => {
  const marks = gitFileMarks([
    file({ path: "src/a.ts", staged: "modified" }),
    file({ path: "src/b/c.ts", staged: "added", unstaged: "modified" }),
    file({ path: "x.ts", unstaged: "conflicted" }),
    file({ path: "new/dir/", unstaged: "untracked" }),
  ]);

  it("marks files: working tree change over staged, conflicts first", () => {
    expect(marks.fileKind("src/a.ts")).toBe("modified");
    expect(marks.fileKind("src/b/c.ts")).toBe("modified");
    expect(marks.fileKind("x.ts")).toBe("conflicted");
    expect(marks.fileKind("src/other.ts")).toBeNull();
  });

  it("treats everything under an untracked directory as untracked", () => {
    expect(marks.fileKind("new/dir/deep/f.ts")).toBe("untracked");
    expect(marks.fileKind("new/dirty.ts")).toBeNull();
  });

  it("flags directories that contain a change, ancestors included", () => {
    expect(marks.dirChanged("src")).toBe(true);
    expect(marks.dirChanged("src/b")).toBe(true);
    expect(marks.dirChanged("new")).toBe(true);
    expect(marks.dirChanged("new/dir")).toBe(true);
    expect(marks.dirChanged("new/dir/deep")).toBe(true);
    expect(marks.dirChanged("docs")).toBe(false);
    expect(marks.dirChanged("new/dirty")).toBe(false);
  });

  it("treats a wholly untracked project directory as all untracked", () => {
    const all = gitFileMarks([file({ path: ".", unstaged: "untracked" })]);
    expect(all.fileKind("a/b.ts")).toBe("untracked");
    expect(all.dirChanged("a")).toBe(true);
    expect(gitFileMarks([]).dirChanged("a")).toBe(false);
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
