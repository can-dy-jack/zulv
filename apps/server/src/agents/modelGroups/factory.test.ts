import { describe, expect, it } from "vite-plus/test";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { openDatabase } from "../../persistence/db.ts";
import { factoryModelGroup, factoryModelPricing } from "./factory.ts";
import { modelGrouperOf, modelPricingOf } from "./index.ts";

describe("factoryModelGroup", () => {
  it("groups by vendor prefix and puts every other vendor in Droid Core", () => {
    const expected: Array<[string, string]> = [
      ["auto", "Optimized Routing"],
      ["claude-opus-5-5", "Anthropic"],
      ["claude-sonnet-5-5", "Anthropic"],
      ["gpt-6-sol", "OpenAI"],
      ["gpt-5.3-codex-fast", "OpenAI"],
      ["gemini-3.8-flash", "Google"],
      ["grok-4.7", "xAI"],
      ["glm-5.2", "Droid Core"],
      ["kimi-k3", "Droid Core"],
      ["qwen3.8-max", "Droid Core"],
      ["deepseek-v4.1-flash", "Droid Core"],
      ["minimax-m3", "Droid Core"],
      ["nemotron-3-ultra", "Droid Core"],
      ["mistral-medium-3.5", "Droid Core"],
    ];
    for (const [id, group] of expected) expect(factoryModelGroup(id, false)).toBe(group);
  });

  it("puts user-added models in Custom Models", () => {
    expect(factoryModelGroup("claude-whatever", true)).toBe("Custom Models");
  });
});

describe("factoryModelPricing", () => {
  it("parses Factory token rate descriptions into multiplier pricing", () => {
    expect(factoryModelPricing({ description: "0.04x Factory token rate" })).toEqual({
      tier: "low",
      multiplier: 0.04,
      multiplierUnit: "Factory token",
    });
    expect(factoryModelPricing({ description: "0.8x Factory token rate" })).toEqual({
      tier: "medium",
      multiplier: 0.8,
      multiplierUnit: "Factory token",
    });
    expect(factoryModelPricing({ description: "1x Factory token rate" })).toEqual({
      tier: "medium",
      multiplier: 1,
      multiplierUnit: "Factory token",
    });
    expect(factoryModelPricing({ description: "3.2x Factory token rate" })).toEqual({
      tier: "high",
      multiplier: 3.2,
      multiplierUnit: "Factory token",
    });
    expect(factoryModelPricing({ description: "0x Factory token rate" })).toBeUndefined();
    expect(factoryModelPricing({ description: "Custom description" })).toBeUndefined();
    expect(factoryModelPricing({})).toBeUndefined();
  });
});

describe("factory model groups end to end", () => {
  const setup = () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "factory-droid", {
      currentId: "claude-sonnet-5-5",
      models: [
        { id: "auto", name: "Auto Model", description: "1x Factory token rate" },
        { id: "claude-sonnet-5-5", name: "Sonnet 5.5", description: "0.8x Factory token rate" },
        { id: "gpt-6-sol", name: "GPT-6 Sol" },
        { id: "glm-5.2", name: "GLM-5.2", description: "0.56x Factory token rate" },
        { id: "claude-opus-5-5", name: "Opus 5.5", description: "1.6x Factory token rate" },
        { id: "grok-4.7", name: "Grok 4.7", group: "From the agent" },
      ],
    });
    return db;
  };
  const agent = {
    id: "factory-droid",
    base: "factory-droid",
    command: ["droid"],
  };
  const groupOf = modelGrouperOf(agent);
  const pricingOf = modelPricingOf(agent);

  it("fills groups and multiplier pricing on read and clusters the picker list", () => {
    const db = setup();
    const state = getAgentModelState(db, "factory-droid", { groupOf, pricingOf });
    const { models } = pickerModels(state);
    expect(models.map((model) => [model.id, model.group])).toEqual([
      ["auto", "Optimized Routing"],
      ["claude-sonnet-5-5", "Anthropic"],
      ["claude-opus-5-5", "Anthropic"],
      ["gpt-6-sol", "OpenAI"],
      ["glm-5.2", "Droid Core"],
      ["grok-4.7", "From the agent"],
    ]);
    expect(models.find((model) => model.id === "claude-sonnet-5-5")?.pricing).toEqual({
      tier: "medium",
      multiplier: 0.8,
      multiplierUnit: "Factory token",
    });
    expect(models.find((model) => model.id === "claude-opus-5-5")?.pricing).toEqual({
      tier: "high",
      multiplier: 1.6,
      multiplierUnit: "Factory token",
    });
    expect(models.find((model) => model.id === "gpt-6-sol")?.pricing).toBeUndefined();
    db.close();
  });

  it("keeps the agent's own group over the inferred one and groups manual models as custom", () => {
    const db = setup();
    updateAgentModels(db, "factory-droid", {
      custom: [{ id: "my-model", name: "Mine", description: "2x Factory token rate" }],
    });
    const state = getAgentModelState(db, "factory-droid", { groupOf, pricingOf });
    expect(state.fetched?.models.find((model) => model.id === "grok-4.7")?.group).toBe(
      "From the agent",
    );
    expect(state.custom[0]?.group).toBe("Custom Models");
    expect(state.custom[0]?.pricing).toBeUndefined();
    db.close();
  });

  it("stays flat without a grouping rule", () => {
    const db = setup();
    const { models } = pickerModels(getAgentModelState(db, "factory-droid"));
    expect(models.map((model) => model.id)).toEqual([
      "auto",
      "claude-sonnet-5-5",
      "gpt-6-sol",
      "glm-5.2",
      "claude-opus-5-5",
      "grok-4.7",
    ]);
    db.close();
  });
});
