import type { Run, RunStatus } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { currentGoal } from "./runGoal.ts";

const run = (ordinal: number, status: RunStatus, extra: Partial<Run> = {}) =>
  ({ id: `r${ordinal}`, ordinal, status, agentId: "codex", ...extra }) as Run;
const goal = { objective: "ship it" };

describe("currentGoal", () => {
  it("shows the goal as soon as the run is created, before the session is ready", () => {
    const { agentId: _agentId, ...starting } = run(1, "starting", { goal });
    expect(currentGoal([starting as Run], "codex")).toMatchObject({ paused: false });
  });

  it("disappears once the run completes", () => {
    expect(currentGoal([run(1, "completed", { goal })], "codex")).toBeNull();
  });

  it("stays paused after a stop or failure, across unrelated turns", () => {
    for (const status of ["interrupted", "failed"] as const)
      expect(currentGoal([run(1, status, { goal }), run(2, "completed")], "codex")).toEqual({
        runId: "r1",
        objective: "ship it",
        paused: true,
        resume: "/goal ship it",
      });
    const native = run(1, "interrupted", { goal: { ...goal, resume: "/goal resume" } });
    expect(currentGoal([native], "codex")?.resume).toBe("/goal resume");
  });

  it("a newer goal replaces the older one, including when it is cancelled or done", () => {
    const old = run(1, "interrupted", { goal });
    const dropped = run(2, "interrupted", { goal: { objective: "new", dropped: true } });
    expect(currentGoal([old, dropped], "codex")).toBeNull();
    expect(currentGoal([old, run(2, "completed", { goal })], "codex")).toBeNull();
    expect(
      currentGoal([old, run(2, "queued", { goal: { objective: "new" } })], "codex")?.runId,
    ).toBe("r1");
  });

  it("hides the goal after switching the provider", () => {
    expect(currentGoal([run(1, "interrupted", { goal })], "claude")).toBeNull();
  });
});
