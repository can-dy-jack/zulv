import { describe, expect, it } from "vite-plus/test";
import { isKiroSpecPath, isSpecTasksPath, parseSpecTasks, specNameOfPath } from "./specs.ts";

describe("parseSpecTasks", () => {
  it("parses basic tasks with pending and completed", () => {
    const content = `# Implementation Plan

- [ ] 1. Create AuthService class
  - [ ] 1.1 Implement login method
  - [x] 1.2 Implement password reset method
- [ ] 2. Create EmailService class
`;
    const report = parseSpecTasks(content);
    expect(report.total).toBe(4);
    expect(report.completed).toBe(1);
    expect(report.inProgress).toBe(0);
    expect(report.tasks).toHaveLength(4);
    expect(report.tasks[0]).toEqual({
      text: "1. Create AuthService class",
      status: "pending",
      depth: 0,
      line: 2,
    });
    expect(report.tasks[1]).toEqual({
      text: "1.1 Implement login method",
      status: "pending",
      depth: 1,
      line: 3,
    });
    expect(report.tasks[2]).toEqual({
      text: "1.2 Implement password reset method",
      status: "completed",
      depth: 1,
      line: 4,
    });
    expect(report.tasks[3]).toEqual({
      text: "2. Create EmailService class",
      status: "pending",
      depth: 0,
      line: 5,
    });
  });

  it("parses in-progress markers", () => {
    const content = `- [~] 1. Working on this
- [-] 2. Also in progress
- [x] 3. Done
- [X] 4. Also done
`;
    const report = parseSpecTasks(content);
    expect(report.total).toBe(4);
    expect(report.completed).toBe(2);
    expect(report.inProgress).toBe(2);
    expect(report.tasks[0]?.status).toBe("in_progress");
    expect(report.tasks[1]?.status).toBe("in_progress");
    expect(report.tasks[2]?.status).toBe("completed");
    expect(report.tasks[3]?.status).toBe("completed");
  });

  it("ignores non-task lines", () => {
    const content = `# Title

Some description text.

## Section

- Not a task
- [ ] Actual task

More text.
`;
    const report = parseSpecTasks(content);
    expect(report.total).toBe(1);
    expect(report.tasks[0]?.text).toBe("Actual task");
  });

  it("handles empty content", () => {
    const report = parseSpecTasks("");
    expect(report.total).toBe(0);
    expect(report.tasks).toHaveLength(0);
  });

  it("handles content with no tasks", () => {
    const report = parseSpecTasks("# Just a title\n\nNo tasks here.");
    expect(report.total).toBe(0);
  });

  it("caps depth at 1 (two levels max)", () => {
    const content = `- [ ] 1. Top
  - [ ] 1.1 Mid
    - [ ] 1.1.1 Deep
`;
    const report = parseSpecTasks(content);
    expect(report.tasks[0]?.depth).toBe(0);
    expect(report.tasks[1]?.depth).toBe(1);
    expect(report.tasks[2]?.depth).toBe(1); // capped
  });

  it("handles tabs as indent", () => {
    const content = `- [ ] 1. Top
\t- [ ] 1.1 Sub with tab
`;
    const report = parseSpecTasks(content);
    expect(report.tasks[1]?.depth).toBe(1);
  });

  it("preserves task number prefix in text", () => {
    const content = `- [ ] 1.2.3 Task with decimal number
`;
    const report = parseSpecTasks(content);
    expect(report.tasks[0]?.text).toBe("1.2.3 Task with decimal number");
  });

  it("tracks line numbers", () => {
    const content = `Line 0
Line 1
- [ ] Task on line 2
Line 3
- [x] Task on line 4
`;
    const report = parseSpecTasks(content);
    expect(report.tasks[0]?.line).toBe(2);
    expect(report.tasks[1]?.line).toBe(4);
  });
});

describe("isSpecTasksPath", () => {
  it("matches valid tasks.md paths", () => {
    expect(isSpecTasksPath(".kiro/specs/my-spec/tasks.md")).toBe(true);
    expect(isSpecTasksPath(".kiro/specs/another/tasks.md")).toBe(true);
  });

  it("rejects non-tasks.md spec files", () => {
    expect(isSpecTasksPath(".kiro/specs/my-spec/design.md")).toBe(false);
    expect(isSpecTasksPath(".kiro/specs/my-spec/requirements.md")).toBe(false);
  });

  it("rejects non-spec paths", () => {
    expect(isSpecTasksPath("src/tasks.md")).toBe(false);
    expect(isSpecTasksPath(".kiro/tasks.md")).toBe(false);
    expect(isSpecTasksPath(".kiro/specs/tasks.md")).toBe(false);
    expect(isSpecTasksPath("tasks.md")).toBe(false);
    expect(isSpecTasksPath(".kiro/specs/a/b/tasks.md")).toBe(false);
  });
});

describe("isKiroSpecPath", () => {
  it("matches any file under .kiro/specs/<name>/", () => {
    expect(isKiroSpecPath(".kiro/specs/my-spec/tasks.md")).toBe(true);
    expect(isKiroSpecPath(".kiro/specs/my-spec/design.md")).toBe(true);
    expect(isKiroSpecPath(".kiro/specs/my-spec/requirements.md")).toBe(true);
    expect(isKiroSpecPath(".kiro/specs/my-spec/bugfix.md")).toBe(true);
    expect(isKiroSpecPath(".kiro/specs/my-spec/extra.txt")).toBe(true);
  });

  it("rejects non-spec paths", () => {
    expect(isKiroSpecPath(".kiro/specs/tasks.md")).toBe(false);
    expect(isKiroSpecPath(".kiro/tasks.md")).toBe(false);
    expect(isKiroSpecPath("src/tasks.md")).toBe(false);
    expect(isKiroSpecPath(".kiro/specs/a/b/c.md")).toBe(false);
  });
});

describe("specNameOfPath", () => {
  it("extracts spec name", () => {
    expect(specNameOfPath(".kiro/specs/my-spec/tasks.md")).toBe("my-spec");
    expect(specNameOfPath(".kiro/specs/user-auth/design.md")).toBe("user-auth");
  });

  it("returns null for non-spec paths", () => {
    expect(specNameOfPath("src/tasks.md")).toBeNull();
    expect(specNameOfPath(".kiro/specs/tasks.md")).toBeNull();
  });
});
