import { describe, expect, it } from "vite-plus/test";
import { goalOnAutonomousTurn, goalOnCompleted, goalOnPrompt, goalStopAction } from "./acpGoal.ts";

describe("goal tracking", () => {
  it("claude: a goal stays until its turn completes or the user clears it", () => {
    const goal = goalOnPrompt("claude", null, "/goal tests pass");
    expect(goalStopAction("claude", goal)).toBe("clear");
    // 目标没结束时的普通消息仍在追它
    expect(goalStopAction("claude", goalOnPrompt("claude", goal, "hello"))).toBe("clear");
    expect(goalOnPrompt("claude", goal, "/goal")).toEqual(goal);
    expect(goalOnCompleted("claude", goal)).toBeNull();
    for (const word of ["clear", "stop", "OFF", "reset", "none", "cancel"])
      expect(goalOnPrompt("claude", goal, `/goal ${word}`)).toBeNull();
  });

  it("codex: a plain message means the goal stopped continuing until an autonomous turn shows up", () => {
    const goal = goalOnPrompt("codex", null, "/goal tests pass");
    expect(goalStopAction("codex", goal)).toBe("pause");
    expect(goalOnCompleted("codex", goal)).toEqual(goal);
    const later = goalOnPrompt("codex", goal, "thanks");
    expect(goalStopAction("codex", later)).toBeNull();
    expect(goalStopAction("codex", goalOnAutonomousTurn(later))).toBe("pause");
  });

  it("codex: pause and clear drop the goal, resume brings one back", () => {
    const goal = goalOnPrompt("codex", null, "/goal tests pass");
    expect(goalOnPrompt("codex", goal, "/goal pause")).toBeNull();
    expect(goalOnPrompt("codex", goal, "/goal clear")).toBeNull();
    expect(goalOnPrompt("codex", null, "/goal resume")).toEqual({ objective: "", live: true });
    // codex 没有 claude 的别名,`stop` 就是目标原文
    expect(goalOnPrompt("codex", null, "/goal stop")?.objective).toBe("stop");
  });

  it("only a leading /goal command counts", () => {
    expect(goalOnPrompt("claude", null, "please run /goal x")).toBeNull();
    expect(goalOnPrompt("claude", null, "/goals x")).toBeNull();
    expect(goalOnAutonomousTurn(null)).toBeNull();
  });
});
