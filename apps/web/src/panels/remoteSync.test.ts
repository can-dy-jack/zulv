import type { GitStatus } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { checksVerdict, syncPlan } from "./remoteSync.ts";

const status = (overrides: Partial<GitStatus>): GitStatus => ({
  branch: "main",
  detached: false,
  head: "abc1234",
  upstream: "origin/main",
  remote: "origin",
  ahead: 0,
  behind: 0,
  baseAhead: null,
  base: null,
  baseBehind: null,
  files: [],
  counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
  operation: null,
  truncated: false,
  ...overrides,
});

describe("syncPlan", () => {
  it("offers nothing without a remote, and only fetch on a detached HEAD", () => {
    expect(syncPlan(status({ remote: null, upstream: null }))).toEqual({
      fetch: false,
      pull: null,
      push: null,
    });
    expect(syncPlan(status({ branch: null, detached: true, upstream: null }))).toEqual({
      fetch: true,
      pull: null,
      push: null,
    });
  });

  it("offers pull when behind and push when ahead", () => {
    expect(syncPlan(status({}))).toEqual({ fetch: true, pull: null, push: null });
    expect(syncPlan(status({ ahead: 2, behind: 3 }))).toEqual({
      fetch: true,
      pull: 3,
      push: { kind: "push", ahead: 2 },
    });
  });

  it("offers to publish a branch that has no upstream", () => {
    expect(syncPlan(status({ upstream: null, ahead: null, behind: null, baseAhead: 4 }))).toEqual({
      fetch: true,
      pull: null,
      push: { kind: "publish", ahead: 4 },
    });
  });
});

describe("checksVerdict", () => {
  it("puts failures first, then pending, then passing", () => {
    expect(checksVerdict(null)).toBeNull();
    expect(checksVerdict({ passing: 3, failing: 1, pending: 1 })).toBe("failing");
    expect(checksVerdict({ passing: 3, failing: 0, pending: 1 })).toBe("pending");
    expect(checksVerdict({ passing: 3, failing: 0, pending: 0 })).toBe("passing");
  });
});
