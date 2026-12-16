import type { GitStatus } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { aheadBehindText, branchLabel, changedFiles } from "./gitBadge.ts";

const status = (overrides: Partial<GitStatus> = {}): GitStatus => ({
  branch: "main",
  detached: false,
  head: "abc1234",
  upstream: null,
  remote: null,
  ahead: null,
  behind: null,
  baseAhead: null,
  base: null,
  baseBehind: null,
  files: [],
  counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
  operation: null,
  truncated: false,
  ...overrides,
});

describe("git badge helpers", () => {
  it("counts distinct changed files, falling back to the counters when truncated", () => {
    const file = { path: "a", staged: "added", unstaged: "modified" } as const;
    expect(changedFiles(status({ files: [file] }))).toBe(1);
    expect(
      changedFiles(
        status({
          files: [file],
          truncated: true,
          counts: { staged: 1, unstaged: 4000, untracked: 0, conflicted: 0 },
        }),
      ),
    ).toBe(4001);
  });

  it("labels the branch, a detached HEAD and a missing status", () => {
    expect(branchLabel(status(), "zulv/x")).toBe("main");
    expect(branchLabel(status({ branch: null, detached: true }), undefined)).toBe("HEAD abc1234");
    expect(branchLabel(null, "zulv/x")).toBe("zulv/x");
    expect(branchLabel(null, undefined)).toBeNull();
  });

  it("formats ahead and behind only when there is something to show", () => {
    expect(aheadBehindText(status())).toBeNull();
    expect(aheadBehindText(status({ ahead: 0, behind: 0 }))).toBeNull();
    expect(aheadBehindText(status({ ahead: 2, behind: 0 }))).toBe("↑2");
    expect(aheadBehindText(status({ ahead: 2, behind: 1 }))).toBe("↑2 ↓1");
  });
});
