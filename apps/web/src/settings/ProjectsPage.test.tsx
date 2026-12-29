import type { Project } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { filterProjects } from "./ProjectsPage.tsx";

const PROJECTS: readonly Project[] = [
  { id: "p-1", name: "zulv", rootPath: "/Users/dev/repos/zulv", isGit: true },
  { id: "p-2", name: "docs", rootPath: "/Users/dev/notes/docs", isGit: false },
  {
    id: "p-3",
    name: "web-app",
    rootPath: "/Users/dev/work/web-app",
    isGit: true,
    defaultThreadMode: "worktree",
  },
];

describe("filterProjects", () => {
  it("filters by git vs non-git type", () => {
    expect(filterProjects(PROJECTS, "", "all").map((p) => p.id)).toEqual(["p-1", "p-2", "p-3"]);
    expect(filterProjects(PROJECTS, "", "git").map((p) => p.id)).toEqual(["p-1", "p-3"]);
    expect(filterProjects(PROJECTS, "", "folder").map((p) => p.id)).toEqual(["p-2"]);
  });

  it("matches project name and root path case-insensitively", () => {
    expect(filterProjects(PROJECTS, "ZULV", "all").map((p) => p.id)).toEqual(["p-1"]);
    expect(filterProjects(PROJECTS, "/notes/", "all").map((p) => p.id)).toEqual(["p-2"]);
    expect(filterProjects(PROJECTS, "work", "git").map((p) => p.id)).toEqual(["p-3"]);
    expect(filterProjects(PROJECTS, "work", "folder")).toEqual([]);
  });
});
