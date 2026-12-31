import { describe, expect, it } from "vite-plus/test";
import { goalMessage } from "./goalCommand.ts";

describe("goalMessage", () => {
  it("prefixes the objective, including ones that start with a path", () => {
    expect(goalMessage("tests pass")).toEqual({ text: "/goal tests pass", isGoal: true });
    expect(goalMessage("/usr/bin is clean")).toEqual({
      text: "/goal /usr/bin is clean",
      isGoal: true,
    });
  });

  it("leaves commands the user typed alone", () => {
    expect(goalMessage("/goal tests pass")).toEqual({ text: "/goal tests pass", isGoal: true });
    expect(goalMessage("/compact")).toEqual({ text: "/compact", isGoal: false });
    expect(goalMessage("/plan do it")).toEqual({ text: "/plan do it", isGoal: false });
    expect(goalMessage("/goals")).toEqual({ text: "/goals", isGoal: false });
  });
});
