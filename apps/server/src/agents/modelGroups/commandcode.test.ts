import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import {
  COMMAND_CODE_PLANS,
  commandCodeModelGroup,
  commandCodeRequiresPlan,
  parseCatalogMinimums,
} from "./commandcode.ts";
import { modelGrouperOf, modelPlanRulesOf } from "./index.ts";

describe("command code model groups", () => {
  const agent = { id: "commandcode", command: ["cmd", "acp"] };
  const reported: AgentModel[] = [
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    { id: "gpt-6-sol", name: "GPT-6 Sol" },
    { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro (latest)" },
    { id: "z-ai/glm-5.3-flash", name: "GLM-5.3 Flash" },
    { id: "zai-org/GLM-5.4", name: "GLM-5.4" },
    { id: "minimax/minimax-m4", name: "MiniMax M4" },
    { id: "MiniMaxAI/MiniMax-M3", name: "MiniMax M3" },
    { id: "Qwen/Qwen4-Max", name: "Qwen 4 Max" },
    { id: "ornith/ornith-1.5-122b", name: "Ornith 1.5 122B" },
    { id: "recursive/flint-v1.1:free", name: "Flint 1.1" },
  ];

  it("names bare ids by their family and prefixed ids by the vendor", () => {
    expect(reported.map((model) => commandCodeModelGroup(model.id))).toEqual([
      "Anthropic",
      "OpenAI",
      "DeepSeek",
      "Z.AI",
      "Z.AI",
      "MiniMax",
      "MiniMax",
      "Qwen",
      "ornith",
      "recursive",
    ]);
  });

  it("leaves unknown bare ids ungrouped", () => {
    expect(commandCodeModelGroup("some-model")).toBeUndefined();
  });

  it("merges vendors that come under several prefixes into one group", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "commandcode", { currentId: "claude-sonnet-5-5", models: reported });
    updateAgentModels(db, "commandcode", {
      custom: [
        { id: "gpt-7", name: "Mine" },
        { id: "bare", name: "Bare" },
      ],
    });
    const { models } = pickerModels(
      getAgentModelState(db, "commandcode", { groupOf: modelGrouperOf(agent) }),
    );
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["Anthropic", "Claude Sonnet 5.5"],
      ["OpenAI", "GPT-6 Sol"],
      ["OpenAI", "Mine"],
      ["DeepSeek", "DeepSeek V4 Pro (latest)"],
      ["Z.AI", "GLM-5.3 Flash"],
      ["Z.AI", "GLM-5.4"],
      ["MiniMax", "MiniMax M4"],
      ["MiniMax", "MiniMax M3"],
      ["Qwen", "Qwen 4 Max"],
      ["ornith", "Ornith 1.5 122B"],
      ["recursive", "Flint 1.1"],
      [undefined, "Bare"],
    ]);
    db.close();
  });
});

describe("command code plans", () => {
  const catalog = JSON.stringify({
    body: {
      data: [
        { id: "deepseek/deepseek-v4-pro", minimumPlan: "individual-go" },
        { id: "claude-sonnet-5-5", minimumPlan: "individual-goat" },
        { id: "gpt-6-sol", minimumPlan: "individual-pro" },
        { id: "claude-opus-5-5", minimumPlan: "individual-provider" },
        { id: "no-plan", name: "x" },
      ],
    },
  });
  const minimums = parseCatalogMinimums(catalog);

  it("reads each model's minimum plan out of cmd's catalog cache, and nothing from other shapes", () => {
    expect(minimums?.get("gpt-6-sol")).toBe("individual-pro");
    expect(minimums?.has("no-plan")).toBe(false);
    expect(parseCatalogMinimums("nope")).toBeNull();
    expect(parseCatalogMinimums(JSON.stringify({ body: {} }))).toBeNull();
  });

  it("names the plan a model needs only when the chosen plan is below it", () => {
    const need = (id: string, plan: string) => commandCodeRequiresPlan(minimums, id, plan);
    expect(need("deepseek/deepseek-v4-pro", "individual-go")).toBeUndefined();
    expect(need("claude-sonnet-5-5", "individual-go")).toBe("GOAT");
    expect(need("claude-sonnet-5-5", "individual-goat")).toBeUndefined();
    expect(need("gpt-6-sol", "individual-goat")).toBe("Pro");
    expect(need("claude-opus-5-5", "individual-max")).toBeUndefined();
    expect(need("claude-opus-5-5", "individual-pro")).toBe("Provider");
  });

  it("does not mark models it knows nothing about, or when the plan or the catalog is unknown", () => {
    expect(commandCodeRequiresPlan(minimums, "unlisted", "individual-go")).toBeUndefined();
    expect(commandCodeRequiresPlan(minimums, "gpt-6-sol", "made-up-plan")).toBeUndefined();
    expect(commandCodeRequiresPlan(null, "gpt-6-sol", "individual-go")).toBeUndefined();
  });

  it("offers the plans from low to high and applies to Command Code only", () => {
    expect(COMMAND_CODE_PLANS.map((plan) => plan.label)).toEqual([
      "Go",
      "GOAT",
      "Pro",
      "Provider",
      "Max",
      "Ultra",
      "Teams Pro",
    ]);
    expect(modelPlanRulesOf({ id: "commandcode", command: ["cmd", "acp"] })?.plans).toBe(
      COMMAND_CODE_PLANS,
    );
    expect(modelPlanRulesOf({ id: "codex", command: ["codex"] })).toBeUndefined();
  });

  it("marks models on read from the stored plan, and clears the marks when the plan is cleared", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "commandcode", {
      currentId: null,
      models: [
        { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro" },
        { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      ],
    });
    const enrichment = {
      plans: COMMAND_CODE_PLANS,
      requiresPlanOf: (model: { id: string }, plan: string) =>
        commandCodeRequiresPlan(minimums, model.id, plan),
    };
    const marks = () =>
      getAgentModelState(db, "commandcode", enrichment).fetched?.models.map((m) => m.requiresPlan);
    expect(marks()).toEqual([undefined, undefined]);
    updateAgentModels(db, "commandcode", { plan: "individual-go" });
    expect(marks()).toEqual([undefined, "GOAT"]);
    expect(getAgentModelState(db, "commandcode", enrichment).plan).toBe("individual-go");
    expect(getAgentModelState(db, "commandcode", enrichment).plans).toBe(COMMAND_CODE_PLANS);
    updateAgentModels(db, "commandcode", { plan: null });
    expect(marks()).toEqual([undefined, undefined]);
    expect(getAgentModelState(db, "commandcode", enrichment).plan).toBeUndefined();
    db.close();
  });
});
