import { SCRATCH_PROJECT_ID, type Project, type ShellThread } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  canSettle,
  filterSidebarThreads,
  duplicateTitle,
  partitionSidebarThreads,
  projectLabel,
  resolveScope,
} from "./sidebarThreads.ts";

const now = "2026-01-01T00:00:00.000Z";
const app: Project = { id: "app", name: "app", rootPath: "/app", isGit: true };
const docs: Project = { id: "docs", name: "docs", rootPath: "/docs", isGit: false };
const scratch: Project = {
  id: SCRATCH_PROJECT_ID,
  name: "No project",
  rootPath: "/s",
  isGit: false,
};
const projects = [app, docs, scratch];
const thread = (id: string, projectId: string, title: string, branch?: string): ShellThread => ({
  thread: {
    id,
    projectId,
    title,
    cwd: "/",
    createdAt: now,
    updatedAt: now,
    ...(branch === undefined ? {} : { worktree: { path: `/wt/${id}`, branch } }),
  },
  latestRun: null,
});
const threads = [
  thread("1", "app", "Fix login"),
  thread("2", "docs", "Write README"),
  thread("3", "app", "Refactor", "zulv/feature-x"),
  thread("4", SCRATCH_PROJECT_ID, "Quick question"),
];
const labelOf = (projectId: string) => {
  const project = projects.find((p) => p.id === projectId);
  return project === undefined ? "" : projectLabel(project, "无项目");
};
const ids = (result: ShellThread[]) => result.map((item) => item.thread.id);

describe("filterSidebarThreads", () => {
  it("keeps every thread, in order, with no query and no scope", () => {
    expect(ids(filterSidebarThreads(threads, { query: " ", scope: null, labelOf }))).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
  });

  it("matches title, worktree branch and project label, ignoring case", () => {
    const search = (query: string) =>
      ids(filterSidebarThreads(threads, { query, scope: null, labelOf }));
    expect(search("LOGIN")).toEqual(["1"]);
    expect(search("feature-x")).toEqual(["3"]);
    expect(search("docs")).toEqual(["2"]);
    expect(search("无项目")).toEqual(["4"]);
    expect(search("nothing")).toEqual([]);
  });

  it("only shows the scoped project's threads, and searches within them", () => {
    expect(ids(filterSidebarThreads(threads, { query: "", scope: app, labelOf }))).toEqual([
      "1",
      "3",
    ]);
    expect(ids(filterSidebarThreads(threads, { query: "readme", scope: app, labelOf }))).toEqual(
      [],
    );
  });
});

describe("resolveScope", () => {
  it("falls back to all projects when the scoped project is gone", () => {
    expect(resolveScope("docs", projects)).toBe(docs);
    expect(resolveScope("missing", projects)).toBeNull();
    expect(resolveScope(null, projects)).toBeNull();
  });
});

describe("projectLabel", () => {
  it("names the scratch project in the interface language", () => {
    expect(projectLabel(scratch, "No project (en)")).toBe("No project (en)");
    expect(projectLabel(app, "x")).toBe("app");
  });
});

describe("partitionSidebarThreads", () => {
  const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
  const entry = (
    id: string,
    options: { created?: string; settledAt?: string; pinnedAt?: string; completedAt?: string } = {},
  ): ShellThread => ({
    thread: {
      ...thread(id, "app", id).thread,
      createdAt: options.created ?? at(1),
      ...(options.settledAt === undefined ? {} : { settledAt: options.settledAt }),
      ...(options.pinnedAt === undefined ? {} : { pinnedAt: options.pinnedAt }),
    },
    latestRun:
      options.completedAt === undefined
        ? null
        : {
            id: `r-${id}`,
            threadId: id,
            ordinal: 1,
            status: "completed",
            userItemId: "i",
            stopRequested: false,
            startedAt: options.completedAt,
            completedAt: options.completedAt,
            error: null,
          },
  });

  it("puts settled threads apart, each group newest first", () => {
    const { active, settled } = partitionSidebarThreads([
      entry("a", { created: at(1) }),
      entry("b", { created: at(2) }),
      entry("c", { created: at(1), completedAt: at(5) }),
      entry("s1", { settledAt: at(3) }),
      entry("s2", { settledAt: at(4) }),
    ]);
    expect(ids(active)).toEqual(["c", "b", "a"]);
    expect(ids(settled)).toEqual(["s2", "s1"]);
  });

  it("puts pinned threads first, the latest pin on top", () => {
    const { active } = partitionSidebarThreads([
      entry("a", { completedAt: at(5) }),
      entry("p1", { pinnedAt: at(2) }),
      entry("b", { created: at(2) }),
      entry("p2", { pinnedAt: at(3) }),
    ]);
    expect(ids(active)).toEqual(["p2", "p1", "a", "b"]);
  });
  it("breaks ties by id so the order is stable", () => {
    const { active } = partitionSidebarThreads([entry("b"), entry("a")]);
    expect(ids(active)).toEqual(["a", "b"]);
  });
});

describe("duplicateTitle", () => {
  it("appends the suffix, clipping the title so the suffix always fits", () => {
    expect(duplicateTitle("Fix login", " (copy)", 200)).toBe("Fix login (copy)");
    expect(duplicateTitle("abcdefghij", "（副本）", 8)).toBe("abcd（副本）");
    expect(duplicateTitle("👍🏽👍🏽👍🏽", "!", 3)).toBe("👍🏽👍🏽!");
  });
});
describe("canSettle", () => {
  it("is false only while a run is active", () => {
    const withStatus = (status: "running" | "completed"): ShellThread => ({
      ...thread("1", "app", "x"),
      latestRun: {
        id: "r",
        threadId: "1",
        ordinal: 1,
        status,
        userItemId: "i",
        stopRequested: false,
        startedAt: now,
        completedAt: null,
        error: null,
      },
    });
    expect(canSettle(thread("1", "app", "x"))).toBe(true);
    expect(canSettle(withStatus("completed"))).toBe(true);
    expect(canSettle(withStatus("running"))).toBe(false);
  });
});
