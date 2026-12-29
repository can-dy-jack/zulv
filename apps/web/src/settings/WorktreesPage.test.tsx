import type { ManagedWorktree, Project } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  configuredProjectHooks,
  filterWorktrees,
  isCleanableWorktree,
  isModifiedWorktree,
  sortWorktrees,
  summarizeWorktreeDisk,
} from "./WorktreesPage.tsx";

const WORKTREES: readonly ManagedWorktree[] = [
  {
    path: "/wt/p1/t1",
    threadId: "t1",
    projectId: "p1",
    projectName: "zulv",
    branch: "zulv/feat-a",
    inUse: true,
    changedFiles: 0,
    commitsAhead: 0,
    lastActivityAt: "2026-12-28T10:00:00.000Z",
  },
  {
    path: "/wt/p1/t2",
    threadId: "t2",
    projectId: "p1",
    projectName: "zulv",
    branch: "zulv/clean-idle",
    inUse: false,
    changedFiles: 0,
    commitsAhead: 0,
    lastActivityAt: "2026-12-29T08:00:00.000Z",
  },
  {
    path: "/wt/p2/t3",
    threadId: "t3",
    projectId: "p2",
    projectName: "api",
    branch: "zulv/dirty-idle",
    inUse: false,
    changedFiles: 2,
    commitsAhead: 1,
    lastActivityAt: "2026-12-27T12:00:00.000Z",
  },
];

describe("WorktreesPage helpers", () => {
  it("classifies cleanable vs modified worktrees accurately", () => {
    expect(isCleanableWorktree(WORKTREES[0]!)).toBe(false);
    expect(isCleanableWorktree(WORKTREES[1]!)).toBe(true);
    expect(isCleanableWorktree(WORKTREES[2]!)).toBe(false);

    expect(isModifiedWorktree(WORKTREES[0]!)).toBe(false);
    expect(isModifiedWorktree(WORKTREES[1]!)).toBe(false);
    expect(isModifiedWorktree(WORKTREES[2]!)).toBe(true);
  });

  it("sorts worktrees by most recent activity first", () => {
    expect(sortWorktrees(WORKTREES).map((w) => w.threadId)).toEqual(["t2", "t1", "t3"]);
  });

  it("filters worktrees by status, project, and search query", () => {
    expect(
      filterWorktrees(WORKTREES, { status: "inUse", projectId: "all", query: "" }).map(
        (w) => w.threadId,
      ),
    ).toEqual(["t1"]);
    expect(
      filterWorktrees(WORKTREES, { status: "cleanable", projectId: "all", query: "" }).map(
        (w) => w.threadId,
      ),
    ).toEqual(["t2"]);
    expect(
      filterWorktrees(WORKTREES, { status: "modified", projectId: "all", query: "" }).map(
        (w) => w.threadId,
      ),
    ).toEqual(["t3"]);
    expect(
      filterWorktrees(WORKTREES, { status: "all", projectId: "p1", query: "feat" }).map(
        (w) => w.threadId,
      ),
    ).toEqual(["t1"]);
    expect(
      filterWorktrees(WORKTREES, { status: "all", projectId: "all", query: "/wt/p2/" }).map(
        (w) => w.threadId,
      ),
    ).toEqual(["t3"]);
  });

  it("detects configured project hooks ignoring whitespace-only values", () => {
    const emptyProject: Project = { id: "p1", name: "a", rootPath: "/a", isGit: true };
    expect(configuredProjectHooks(emptyProject)).toEqual([]);

    const fullProject: Project = {
      id: "p2",
      name: "b",
      rootPath: "/b",
      isGit: true,
      worktreeSetup: "pnpm install",
      worktreeCopy: "  ",
      worktreeTeardown: "pkill -f dev",
    };
    expect(configuredProjectHooks(fullProject)).toEqual(["setup", "teardown"]);
  });

  it("summarizes disk usage completeness across worktrees", () => {
    const partial = new Map<string, number | null>([
      ["/wt/p1/t1", 1024],
      ["/wt/p1/t2", null],
    ]);
    expect(summarizeWorktreeDisk(WORKTREES, partial)).toEqual({
      total: 1024,
      complete: false,
      knownCount: 1,
    });

    const complete = new Map<string, number | null>([
      ["/wt/p1/t1", 1024],
      ["/wt/p1/t2", 2048],
      ["/wt/p2/t3", 512],
    ]);
    expect(summarizeWorktreeDisk(WORKTREES, complete)).toEqual({
      total: 3584,
      complete: true,
      knownCount: 3,
    });
  });
});
