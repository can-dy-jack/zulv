import { describe, expect, it } from "vite-plus/test";
import {
  getAgentModelState,
  learnModelCapabilities,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { openDatabase } from "../../persistence/db.ts";
import {
  modelCapabilitiesOf,
  modelFreeOf,
  modelGrouperOf,
  modelPricingOf,
  modelThinkingLevelsOrderOf,
} from "./index.ts";
import {
  qoderModelCapabilities,
  qoderModelFree,
  qoderModelGroup,
  qoderModelPricing,
  qoderThinkingLevels,
} from "./qoder.ts";

describe("qoderModelGroup", () => {
  it("groups by vendor from the display name and keeps Qoder's own models together", () => {
    const expected: Array<[string, string, string]> = [
      ["auto", "Auto (default)", "Optimized Routing"],
      ["ultimate", "Ultimate", "Qoder"],
      ["efficient", "Efficient", "Qoder"],
      ["smodel", "Sonus", "Qoder"],
      ["qmodel_latest", "Qwen4-Max", "Qwen"],
      ["kmodel_latest", "Kimi-K3.1-Pro", "Moonshot AI"],
      ["gmodel_latest", "GLM-5.4", "Z.AI"],
      ["dmodel", "DeepSeek-V4-Pro", "DeepSeek"],
      ["mmodel_latest", "MiniMax-M4", "MiniMax"],
      ["jmodel", "Step-5", "StepFun"],
      ["xmodel", "MiMo-V2.6-Pro", "Xiaomi"],
      ["unknown", "Mystery", "Qoder"],
    ];
    for (const [id, name, group] of expected) {
      expect(qoderModelGroup({ id, name }, false)).toBe(group);
    }
    expect(qoderModelGroup({ id: "my", name: "Qwen4-Max" }, true)).toBe("Custom Models");
  });
});

describe("qoderModelPricing / qoderModelFree", () => {
  it("parses Credit multipliers from descriptions and marks 0.00x models free", () => {
    expect(qoderModelPricing({ description: "Vision · 0.30x Credit" })).toEqual({
      tier: "low",
      multiplier: 0.3,
      multiplierUnit: "Credit",
    });
    expect(qoderModelPricing({ description: "Reasoning · Vision · New · 1.00x Credit" })).toEqual({
      tier: "medium",
      multiplier: 1,
      multiplierUnit: "Credit",
    });
    expect(qoderModelPricing({ description: "Reasoning · Vision · 2.00x Credit" })).toEqual({
      tier: "high",
      multiplier: 2,
      multiplierUnit: "Credit",
    });
    expect(qoderModelPricing({ description: "Vision · 0.00x Credit" })).toBeUndefined();
    expect(qoderModelPricing({ description: "Custom description" })).toBeUndefined();
    expect(qoderModelPricing({})).toBeUndefined();
    expect(qoderModelFree({ description: "Vision · 0.00x Credit" })).toBe(true);
    expect(qoderModelFree({ description: "Vision · 0.30x Credit" })).toBeUndefined();
    expect(qoderModelFree({})).toBeUndefined();
  });
});

describe("qoderModelCapabilities", () => {
  it("reads Reasoning and Vision tags into capabilities", () => {
    expect(
      qoderModelCapabilities({ description: "Reasoning · Vision · New · 8.00x Credit" }),
    ).toEqual({
      input: ["text", "image"],
      reasoning: true,
    });
    expect(qoderModelCapabilities({ description: "Vision · 0.30x Credit" })).toEqual({
      input: ["text", "image"],
    });
    expect(qoderModelCapabilities({ description: "Reasoning · 0.10x Credit" })).toEqual({
      reasoning: true,
    });
    expect(qoderModelCapabilities({ description: "New · 0.10x Credit" })).toBeUndefined();
    expect(qoderModelCapabilities({})).toBeUndefined();
  });
});

describe("qoderThinkingLevels", () => {
  it("sorts the alphabetically reported levels from low to high, with none as off", () => {
    const reported = [
      { id: "xhigh", name: "Extra High" },
      { id: "high", name: "High" },
      { id: "low", name: "Low" },
      { id: "max", name: "Max" },
      { id: "medium", name: "Medium" },
      { id: "none", name: "None" },
    ];
    expect(qoderThinkingLevels(reported).map((level) => level.id)).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("keeps unknown levels in their reported order at the end", () => {
    const reported = [{ id: "high" }, { id: "weird" }, { id: "none" }, { id: "other" }];
    expect(qoderThinkingLevels(reported).map((level) => level.id)).toEqual([
      "none",
      "high",
      "weird",
      "other",
    ]);
  });
});

describe("qoder model rules end to end", () => {
  const setup = () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "qoder", {
      currentId: "auto",
      models: [
        { id: "auto", name: "Auto (default)", description: "Vision · 0.30x Credit" },
        { id: "efficient", name: "Efficient", description: "Vision · 0.00x Credit" },
        {
          id: "smodel",
          name: "Sonus",
          description: "Reasoning · Vision · New · 8.00x Credit",
        },
        {
          id: "qmodel_latest",
          name: "Qwen4-Max",
          description: "Reasoning · Vision · New · 0.40x Credit",
        },
        {
          id: "reported",
          name: "Reported",
          description: "Vision · 0.50x Credit",
          capabilities: { input: ["text"] },
        },
        { id: "plain", name: "Plain" },
      ],
    });
    return db;
  };
  const agent = { id: "qoder", base: "qoder", command: ["qodercli", "--acp"] };
  const enrichment = {
    groupOf: modelGrouperOf(agent),
    pricingOf: modelPricingOf(agent),
    freeOf: modelFreeOf(agent),
    capabilitiesOf: modelCapabilitiesOf(agent),
  };

  it("fills groups, Credit pricing, free flags and capabilities on read", () => {
    const db = setup();
    const state = getAgentModelState(db, "qoder", enrichment);
    const { models } = pickerModels(state);
    const byId = (id: string) => models.find((model) => model.id === id);
    expect(models.map((model) => [model.id, model.group])).toEqual([
      ["auto", "Optimized Routing"],
      ["efficient", "Qoder"],
      ["smodel", "Qoder"],
      ["reported", "Qoder"],
      ["plain", "Qoder"],
      ["qmodel_latest", "Qwen"],
    ]);
    expect(byId("efficient")?.free).toBe(true);
    expect(byId("efficient")?.pricing).toBeUndefined();
    expect(byId("efficient")?.capabilities).toEqual({ input: ["text", "image"] });
    expect(byId("auto")?.pricing).toEqual({
      tier: "low",
      multiplier: 0.3,
      multiplierUnit: "Credit",
    });
    expect(byId("smodel")?.pricing).toEqual({
      tier: "high",
      multiplier: 8,
      multiplierUnit: "Credit",
    });
    expect(byId("smodel")?.capabilities).toEqual({ input: ["text", "image"], reasoning: true });
    // 描述推出来的能力不算模型库估算,也不该覆盖 agent 自己上报的
    expect(byId("auto")?.estimatedFields).toBeUndefined();
    expect(byId("reported")?.capabilities).toEqual({ input: ["text"] });
    expect(byId("plain")?.free).toBeUndefined();
    expect(byId("plain")?.capabilities).toBeUndefined();
    db.close();
  });

  it("does not apply description rules to user-added models", () => {
    const db = setup();
    updateAgentModels(db, "qoder", {
      custom: [
        {
          id: "my-model",
          name: "My Qwen",
          description: "Reasoning · Vision · 0.00x Credit",
        },
      ],
    });
    const state = getAgentModelState(db, "qoder", enrichment);
    expect(state.custom[0]?.group).toBe("Custom Models");
    expect(state.custom[0]?.free).toBeUndefined();
    expect(state.custom[0]?.pricing).toBeUndefined();
    expect(state.custom[0]?.capabilities).toBeUndefined();
    db.close();
  });

  it("orders the levels learned from a session on read", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "qoder", {
      currentId: "jmodel",
      models: [{ id: "jmodel", name: "Step-5" }],
    });
    learnModelCapabilities(db, "qoder", "jmodel", {
      thinkingLevels: [
        { id: "xhigh", name: "Extra High" },
        { id: "high", name: "High" },
        { id: "max", name: "Max" },
        { id: "low", name: "Low" },
        { id: "medium", name: "Medium" },
        { id: "none", name: "None" },
      ],
    });
    const state = getAgentModelState(db, "qoder", {
      orderThinkingLevels: modelThinkingLevelsOrderOf(agent),
    });
    expect(
      state.fetched?.models[0]?.capabilities?.thinkingLevels?.map((level) => level.id),
    ).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    db.close();
  });
});
