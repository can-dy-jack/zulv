import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../persistence/db.ts";
import {
  clusterByGroup,
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "./agentModels.ts";
import { devinModelName, factoryModelGroup, modelGrouperOf, modelNamerOf } from "./modelGroups.ts";

const m = (id: string, group?: string): AgentModel => ({
  id,
  name: id,
  ...(group === undefined ? {} : { group }),
});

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

describe("modelGrouperOf", () => {
  it("applies to Factory agents only", () => {
    const factory = [
      { id: "factory-droid", base: "factory-droid", command: ["npx", "droid@1.33.0"] },
      { id: "mine", command: ["/opt/bin/droid", "exec"] },
    ];
    for (const agent of factory) expect(modelGrouperOf(agent)).toBeTypeOf("function");
    expect(modelGrouperOf({ id: "codex", command: ["codex"] })).toBeUndefined();
    expect(modelGrouperOf({ id: "x", base: "kiro", command: ["kiro", "acp"] })).toBeUndefined();
  });
});

describe("devinModelName", () => {
  it("drops the default effort word but keeps the variant words", () => {
    const expected: Array<[string, string | undefined]> = [
      ["SWE-2.1 Medium", "SWE-2.1"],
      ["SWE-2 High", "SWE-2"],
      ["SWE-2 Medium Priority", "SWE-2 Priority"],
      ["SWE-2 Flash Medium", "SWE-2 Flash"],
      ["SWE-2 Flash Medium Priority", "SWE-2 Flash Priority"],
      ["GLM-5.2 High 1M", "GLM-5.2 1M"],
      ["SWE-2.1 Priority", undefined],
      ["Claude Sonnet 5.5", undefined],
      ["Fusion (Claude Opus 5.5 Medium + SWE-2 High)", undefined],
    ];
    for (const [name, shown] of expected) expect(devinModelName(name)).toBe(shown);
  });
});

describe("modelNamerOf", () => {
  it("applies to Devin only and leaves manual models alone", () => {
    expect(modelNamerOf({ id: "devin", command: ["devin", "acp"] })).toBeTypeOf("function");
    expect(modelNamerOf({ id: "mine", command: ["/usr/local/bin/devin", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(modelNamerOf({ id: "codex", command: ["codex"] })).toBeUndefined();
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "devin", {
      currentId: "swe-2-1-medium",
      models: [{ id: "swe-2-1-medium", name: "SWE-2.1 Medium" }],
    });
    updateAgentModels(db, "devin", { custom: [{ id: "mine", name: "Mine High" }] });
    const state = getAgentModelState(db, "devin", {
      nameOf: modelNamerOf({ id: "devin", command: ["devin", "acp"] }),
    });
    expect(state.fetched?.models[0]?.name).toBe("SWE-2.1");
    expect(state.custom[0]?.name).toBe("Mine High");
    db.close();
  });
});

describe("clusterByGroup", () => {
  it("keeps groups together in first-seen order and the original order inside a group", () => {
    const result = clusterByGroup([m("a1", "A"), m("b1", "B"), m("a2", "A"), m("c"), m("b2", "B")]);
    expect(result.map((model) => model.id)).toEqual(["a1", "a2", "b1", "b2", "c"]);
  });

  it("returns the list untouched when nothing is grouped", () => {
    const list = [m("x"), m("y"), m("z")];
    expect(clusterByGroup(list)).toEqual(list);
  });
});

describe("model groups end to end", () => {
  const setup = () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "factory-droid", {
      currentId: "claude-sonnet-5-5",
      models: [
        { id: "auto", name: "Auto Model" },
        { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
        { id: "gpt-6-sol", name: "GPT-6 Sol" },
        { id: "glm-5.2", name: "GLM-5.2" },
        { id: "claude-opus-5-5", name: "Opus 5.5" },
        { id: "grok-4.7", name: "Grok 4.7", group: "From the agent" },
      ],
    });
    return db;
  };
  const groupOf = modelGrouperOf({
    id: "factory-droid",
    base: "factory-droid",
    command: ["droid"],
  });

  it("fills groups on read and clusters the picker list", () => {
    const db = setup();
    const state = getAgentModelState(db, "factory-droid", { groupOf });
    const { models } = pickerModels(state);
    expect(models.map((model) => [model.id, model.group])).toEqual([
      ["auto", "Optimized Routing"],
      ["claude-sonnet-5-5", "Anthropic"],
      ["claude-opus-5-5", "Anthropic"],
      ["gpt-6-sol", "OpenAI"],
      ["glm-5.2", "Droid Core"],
      ["grok-4.7", "From the agent"],
    ]);
    db.close();
  });

  it("keeps the agent's own group over the inferred one and groups manual models as custom", () => {
    const db = setup();
    updateAgentModels(db, "factory-droid", { custom: [{ id: "my-model", name: "Mine" }] });
    const state = getAgentModelState(db, "factory-droid", { groupOf });
    expect(state.fetched?.models.find((model) => model.id === "grok-4.7")?.group).toBe(
      "From the agent",
    );
    expect(state.custom[0]?.group).toBe("Custom Models");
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
