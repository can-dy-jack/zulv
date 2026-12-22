import { describe, expect, it } from "vite-plus/test";
import {
  feedbackArtifactOf,
  firstNonPlan,
  modeAxesOf,
  parsePlanEntries,
  proposedPlanOf,
  stepsPlanOf,
  withAxisCurrent,
  withCurrentMode,
  type ModeSetup,
} from "./acpPlanMode.ts";

const select = (id: string, category: string, values: string[], current = values[0] ?? "") => ({
  id,
  category,
  type: "select",
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
const legacy = (ids: string[], current = ids[0] ?? "") => ({
  currentModeId: current,
  availableModes: ids.map((id) => ({ id, name: id })),
});

// 2026-12-14 本机各 Provider 的 session/new 里和模式有关的部分(见 plan/plan-mode.md 第一节)
const SETUPS: Record<string, ModeSetup> = {
  claude: {
    configOptions: [
      select("mode", "mode", ["default", "acceptEdits", "auto", "bypassPermissions", "plan"]),
    ],
    modes: legacy(["default", "acceptEdits", "auto", "bypassPermissions", "plan"]),
  },
  codex: {
    configOptions: [
      select("mode", "mode", ["read-only", "workspace-write", "agent", "agent-full-access"]),
      select("collaboration_mode", "collaboration_mode", ["default", "plan"]),
    ],
  },
  opencode: { configOptions: [select("mode", "mode", ["build", "plan"])] },
  gemini: { modes: legacy(["default", "autoEdit", "yolo", "plan"]) },
  kimi: { configOptions: [select("mode", "mode", ["default", "auto", "yolo", "plan"])] },
  commandcode: { modes: legacy(["default", "auto-accept", "dont-ask", "bypass", "plan"]) },
  devin: {
    configOptions: [select("mode", "mode", ["accept-edits", "smart", "ask", "bypass", "plan"])],
  },
  omp: { configOptions: [select("mode", "mode", ["default", "plan"])] },
  // 0.233.0 实测两种写法都给(和 Claude 一样):权限轴取配置项
  droid: {
    configOptions: [
      select("autonomy_level", "mode", ["normal", "spec", "auto-low", "auto-medium", "auto-high"]),
    ],
    modes: legacy(["normal", "spec", "auto-low", "auto-medium", "auto-high"]),
  },
  kiro: { configOptions: [select("mode", "mode", ["default", "plan", "spec", "quick-spec"])] },
  deepseek: {
    configOptions: [
      select(
        "sandbox",
        "mode",
        ["read-only", "workspace-write", "danger-full-access"],
        "workspace-write",
      ),
    ],
    modes: legacy(["default", "plan"]),
  },
  grok: { configOptions: [select("model", "model", ["grok-4"])] },
};

describe("modeAxesOf", () => {
  it("计划和权限在同一组(Claude、opencode、Gemini、Kimi、Command Code、Devin、omp、Kiro)", () => {
    for (const name of [
      "claude",
      "opencode",
      "gemini",
      "kimi",
      "commandcode",
      "devin",
      "omp",
      "kiro",
    ]) {
      const axes = modeAxesOf(SETUPS[name]!);
      expect(axes.plan, name).toBeNull();
      expect(axes.planId, name).toBe("plan");
      expect(axes.mode?.ids, name).toContain("plan");
    }
    // Claude 两种写法都给:权限轴取配置项
    expect(modeAxesOf(SETUPS["claude"]!).mode?.configId).toBe("mode");
    // Gemini 只有旧写法:走 session/set_mode
    expect(modeAxesOf(SETUPS["gemini"]!).mode?.configId).toBeUndefined();
  });

  it("Factory Droid 的计划档叫 spec", () => {
    const axes = modeAxesOf(SETUPS["droid"]!);
    expect(axes).toMatchObject({ plan: null, planId: "spec" });
    // 两种写法都给时权限轴取配置项(走 session/set_config_option)
    expect(axes.mode?.configId).toBe("autonomy_level");
    expect(axes.mode?.ids).toEqual(["normal", "spec", "auto-low", "auto-medium", "auto-high"]);
  });

  it("Codex 的计划是独立的 collaboration_mode", () => {
    const axes = modeAxesOf(SETUPS["codex"]!);
    expect(axes.planId).toBe("plan");
    expect(axes.plan).toEqual({
      configId: "collaboration_mode",
      ids: ["default", "plan"],
      current: "default",
    });
    expect(axes.mode?.configId).toBe("mode");
  });

  it("DeepSeek:权限在 sandbox 配置项,计划在旧写法的 modes", () => {
    const axes = modeAxesOf(SETUPS["deepseek"]!);
    expect(axes.mode?.configId).toBe("sandbox");
    expect(axes.plan).toEqual({
      configId: undefined,
      ids: ["default", "plan"],
      current: "default",
    });
    expect(axes.planId).toBe("plan");
  });

  it("没有计划模式(Grok、什么都没声明)", () => {
    expect(modeAxesOf(SETUPS["grok"]!)).toEqual({ mode: null, plan: null, planId: null });
    expect(modeAxesOf({})).toEqual({ mode: null, plan: null, planId: null });
  });
});

describe("当前模式", () => {
  it("current_mode_update 同时改旧写法和含这个 id 的 mode 配置项", () => {
    const next = withCurrentMode(SETUPS["claude"]!, "plan");
    expect(next.modes?.currentModeId).toBe("plan");
    expect(next.configOptions?.[0]?.currentValue).toBe("plan");
    expect(modeAxesOf(next).mode?.current).toBe("plan");
  });

  it("只改指定的那一组", () => {
    const codex = SETUPS["codex"]!;
    const axes = modeAxesOf(codex);
    const next = withAxisCurrent(codex, axes.plan!, "plan");
    expect(modeAxesOf(next).plan?.current).toBe("plan");
    expect(modeAxesOf(next).mode?.current).toBe("read-only");
    const deepseek = SETUPS["deepseek"]!;
    const legacyNext = withAxisCurrent(deepseek, modeAxesOf(deepseek).plan!, "plan");
    expect(legacyNext.modes?.currentModeId).toBe("plan");
    expect(modeAxesOf(legacyNext).mode?.current).toBe("workspace-write");
  });

  it("退出计划时回到的第一个非计划档", () => {
    expect(firstNonPlan({ configId: "m", ids: ["plan", "spec", "build"], current: "plan" })).toBe(
      "build",
    );
    expect(firstNonPlan({ configId: "m", ids: ["plan"], current: "plan" })).toBeNull();
  });
});

describe("parsePlanEntries", () => {
  it("规整优先级和状态,跳过没有内容的", () => {
    expect(
      parsePlanEntries([
        { content: " Read code ", priority: "high", status: "completed" },
        { content: "Write tests", priority: "urgent", status: "doing" },
        { content: "  " },
        "nope",
      ]),
    ).toEqual([
      { content: "Read code", priority: "high", status: "completed" },
      { content: "Write tests", priority: "medium", status: "pending" },
    ]);
    expect(parsePlanEntries(undefined)).toEqual([]);
  });
});

describe("proposedPlanOf", () => {
  it("参数里的 plan 优先,其次计划文件,最后工具调用内容里的文字", () => {
    expect(proposedPlanOf({ rawInput: { plan: " # Plan " } })).toBe("# Plan");
    const read = (path: string) => (path === "/tmp/p.md" ? "# From file" : null);
    expect(proposedPlanOf({ rawInput: { planFilePath: "/tmp/p.md" } }, read)).toBe("# From file");
    expect(proposedPlanOf({ rawInput: { plan_path: "/tmp/missing.md" } }, read)).toBeUndefined();
    expect(
      proposedPlanOf({
        rawInput: {},
        content: [{ type: "content", content: { type: "text", text: "1. step" } }],
      }),
    ).toBe("1. step");
    expect(proposedPlanOf({})).toBeUndefined();
  });
});

describe("stepsPlanOf", () => {
  it("maps Antigravity's update_steps onto to-do entries", () => {
    expect(
      stepsPlanOf("update_steps", {
        steps: [
          { status: "done", title: " Read " },
          { status: "in_progress", title: "Write" },
          { status: "weird", title: "Run" },
          { status: "pending", title: " " },
          { title: 3 },
        ],
      }),
    ).toEqual([
      { content: "Read", priority: "medium", status: "completed" },
      { content: "Write", priority: "medium", status: "in_progress" },
      { content: "Run", priority: "medium", status: "pending" },
    ]);
    expect(stepsPlanOf("update_steps", { steps: [] })).toEqual([]);
  });
  it("ignores other tools and malformed input", () => {
    expect(stepsPlanOf("write_file", { steps: [] })).toBeUndefined();
    expect(stepsPlanOf(undefined, { steps: [] })).toBeUndefined();
    expect(stepsPlanOf("update_steps", { steps: "x" })).toBeUndefined();
    expect(stepsPlanOf("update_steps", null)).toBeUndefined();
  });
});

describe("feedbackArtifactOf", () => {
  const meta = { RequestFeedback: true, UserFacing: true, Summary: "s" };
  const path = "/home/u/.gemini/antigravity-cli/brain/s/implementation_plan.md";
  const read = (p: string) => (p === path ? "# Edited plan\n" : null);
  it("takes the content of a whole-file write", () => {
    expect(
      feedbackArtifactOf({
        rawInput: { ArtifactMetadata: meta, Content: " # Plan \n", Path: path },
      }),
    ).toBe("# Plan");
  });
  it("reads the file after a partial edit completes", () => {
    const rawInput = { ArtifactMetadata: meta, Path: path, Target: "a", Replacement: "b" };
    expect(feedbackArtifactOf({ rawInput, status: "in_progress" }, read)).toBeUndefined();
    expect(feedbackArtifactOf({ rawInput, status: "completed" }, read)).toBe("# Edited plan");
  });
  it("only counts artifacts that ask for review", () => {
    const write = { Content: "# Task", Path: path };
    expect(feedbackArtifactOf({ rawInput: write })).toBeUndefined();
    expect(
      feedbackArtifactOf({
        rawInput: { ...write, ArtifactMetadata: { RequestFeedback: false, UserFacing: true } },
      }),
    ).toBeUndefined();
    expect(feedbackArtifactOf({})).toBeUndefined();
  });
});
