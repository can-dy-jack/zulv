import { describe, expect, it } from "vite-plus/test";
import { planDefaultIndex } from "./planApproval.ts";

// claude-agent-acp 的 ExitPlanMode 选项(带"清空上下文")
const claude = [
  {
    optionId: "exit-plan-clear-auto",
    name: "Yes, clear context (40% used) and use auto mode",
    kind: "allow_always",
  },
  { optionId: "exit-plan-auto", name: "Yes, and use auto mode", kind: "allow_always" },
  { optionId: "exit-plan-bypass", name: "Yes, and bypass permissions", kind: "allow_always" },
  { optionId: "exit-plan-accept-edits", name: "Yes, and auto-accept edits", kind: "allow_always" },
  { optionId: "exit-plan-default", name: "Yes, and manually approve edits", kind: "allow_once" },
  { optionId: "reject", name: "No, keep planning", kind: "reject_once" },
] as const;

describe("planDefaultIndex", () => {
  it("选中和线程权限档对应的批准项", () => {
    expect(planDefaultIndex(claude, "approval-required")).toBe(4);
    expect(planDefaultIndex(claude, "auto-accept-edits")).toBe(3);
    expect(planDefaultIndex(claude, "full-access")).toBe(2);
  });

  it("认不出时选第一个不清空上下文的批准项,不选拒绝", () => {
    const options = [
      { optionId: "clear", name: "Yes, clear context", kind: "allow_always" },
      { optionId: "proceed", name: "Proceed", kind: "allow_once" },
      { optionId: "no", name: "Keep planning", kind: "reject_once" },
    ] as const;
    expect(planDefaultIndex(options, "approval-required")).toBe(1);
    expect(planDefaultIndex([options[2]], "full-access")).toBe(0);
  });
});
