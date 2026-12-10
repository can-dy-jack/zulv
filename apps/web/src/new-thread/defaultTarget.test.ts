import { SCRATCH_PROJECT_ID, type Project, type ShellThread } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pickDefaultTarget } from "./defaultTarget.ts";

const app: Project = {
  id: "app",
  name: "app",
  rootPath: "/app",
  isGit: true,
  defaultThreadMode: "worktree",
};
const docs: Project = { id: "docs", name: "docs", rootPath: "/docs", isGit: false };
const projects = [app, docs];
const thread = (id: string, projectId: string, updatedAt: string): ShellThread => ({
  thread: { id, projectId, title: id, cwd: "/", createdAt: updatedAt, updatedAt },
  latestRun: null,
});

describe("pickDefaultTarget", () => {
  it("uses the remembered project with its default workspace mode", () => {
    expect(pickDefaultTarget(projects, [], "app")).toEqual({ projectId: "app", worktree: true });
    expect(pickDefaultTarget(projects, [], "docs")).toEqual({
      projectId: "docs",
      worktree: false,
    });
  });
  it("keeps the remembered 'no project' even though it is not in the list yet", () => {
    expect(pickDefaultTarget(projects, [], SCRATCH_PROJECT_ID)).toEqual({
      projectId: SCRATCH_PROJECT_ID,
      worktree: false,
    });
  });
  it("falls back to the project of the most recently active thread", () => {
    const threads = [
      thread("old", "app", "2026-01-01T00:00:00.000Z"),
      thread("new", "docs", "2026-02-01T00:00:00.000Z"),
    ];
    expect(pickDefaultTarget(projects, threads, null).projectId).toBe("docs");
    expect(pickDefaultTarget(projects, threads, "gone").projectId).toBe("docs");
  });
  it("falls back to the first project, then to 'no project'", () => {
    expect(pickDefaultTarget(projects, [], null).projectId).toBe("app");
    expect(pickDefaultTarget([], [], null).projectId).toBe(SCRATCH_PROJECT_ID);
  });
});
