import type { Run, RunStatus } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { currentGoal } from "./runGoal.ts";

const run = (ordinal: number, status: RunStatus, extra: Partial<Run> = {}) =>
  ({ ordinal, status, agentId: "codex", ...extra }) as Run;
const active = { objective: "ship it", status: "active" } as const;
const paused = { objective: "ship it", status: "paused" } as const;

describe("currentGoal", () => {
  it("shows an active goal only while its run is running", () => {
    expect(currentGoal([run(1, "running", { goal: active })], "codex")).toEqual(active);
    expect(currentGoal([run(1, "completed", { goal: active })], "codex")).toBeNull();
    expect(currentGoal([run(1, "interrupted", { goal: active })], "codex")).toBeNull();
  });

  it("keeps a paused goal until a later turn runs, ignoring queued and cancelled ones", () => {
    const stopped = run(1, "interrupted", { goal: paused });
    expect(currentGoal([stopped], "codex")).toEqual(paused);
    expect(currentGoal([stopped, run(2, "queued"), run(3, "cancelled")], "codex")).toEqual(paused);
    expect(currentGoal([stopped, run(2, "completed")], "codex")).toBeNull();
  });

  it("hides the goal after switching the provider", () => {
    expect(currentGoal([run(1, "interrupted", { goal: paused })], "claude")).toBeNull();
  });
});
