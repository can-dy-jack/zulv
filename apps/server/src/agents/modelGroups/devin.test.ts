import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { devinFusionOf, devinModelGroup, devinModelName } from "./devin.ts";
import { modelFusionOf, modelGrouperOf, modelNamerOf } from "./index.ts";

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

describe("devin model names", () => {
  it("renames fetched models and leaves manual models alone", () => {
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

describe("devin model groups", () => {
  const agent = { id: "devin", command: ["devin", "acp"] };
  const reported: AgentModel[] = [
    { id: "adaptive", name: "Adaptive" },
    { id: "swe-2-1-medium", name: "SWE-2.1 Medium" },
    { id: "claude-opus-5-5-medium", name: "Claude Opus 5.5" },
    { id: "gpt-6-sol-medium", name: "GPT-6 Sol" },
    {
      id: "fusion-claude-opus-5-5-medium-sidekick-swe-2-medium",
      name: "Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)",
    },
    {
      id: "fusion-gpt-6-2-sol-high-sidekick-glm-5-2",
      name: "Fusion (GPT-6.2 Sol High Thinking + GLM-5.2 High)",
    },
    {
      id: "fusion-claude-opus-5-5-medium-sidekick-gpt-6-luna-high",
      name: "Fusion (Claude Opus 5.5 Medium + GPT-6 Luna High Thinking)",
    },
    { id: "fusion-odd", name: "Fusion odd" },
    { id: "claude-opus-4-6-thinking-1m", name: "Claude Opus 4.6 Thinking 1M" },
    { id: "kimi-k3-high", name: "Kimi K3" },
    { id: "glm-5-2-1m", name: "GLM-5.2 High 1M" },
    { id: "nemotron-3-ultra-high", name: "Nemotron 3 Ultra" },
    { id: "unknown-model", name: "Unknown" },
  ];

  it("groups plain models by the vendor prefix, and Fusion models with Cognition", () => {
    expect(reported.map(devinModelGroup)).toEqual([
      "Cognition",
      "Cognition",
      "Anthropic",
      "OpenAI",
      "Cognition",
      "Cognition",
      "Cognition",
      "Cognition",
      "Anthropic",
      "Moonshot AI",
      "Z.AI",
      "NVIDIA",
      undefined,
    ]);
  });

  it("pulls the vendor runs together, Fusion models staying inside the Cognition run", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "devin", { currentId: "adaptive", models: reported });
    updateAgentModels(db, "devin", { custom: [{ id: "gpt-7", name: "Mine" }] });
    const state = getAgentModelState(db, "devin", {
      groupOf: modelGrouperOf(agent),
      nameOf: modelNamerOf(agent),
    });
    const { models } = pickerModels(state);
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["Cognition", "Adaptive"],
      ["Cognition", "SWE-2.1"],
      ["Cognition", "Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)"],
      ["Cognition", "Fusion (GPT-6.2 Sol High Thinking + GLM-5.2 High)"],
      ["Cognition", "Fusion (Claude Opus 5.5 Medium + GPT-6 Luna High Thinking)"],
      ["Cognition", "Fusion odd"],
      ["Anthropic", "Claude Opus 5.5"],
      ["Anthropic", "Claude Opus 4.6 Thinking 1M"],
      ["OpenAI", "GPT-6 Sol"],
      ["OpenAI", "Mine"],
      ["Moonshot AI", "Kimi K3"],
      ["Z.AI", "GLM-5.2 1M"],
      ["NVIDIA", "Nemotron 3 Ultra"],
      [undefined, "Unknown"],
    ]);
    db.close();
  });
});

describe("devin fusion", () => {
  const agent = { id: "devin", command: ["devin", "acp"] };

  it("reads the main and sidekick out of a Fusion model, and only out of one", () => {
    expect(
      devinFusionOf({
        id: "fusion-gpt-6-2-sol-high-sidekick-glm-5-2",
        name: "Fusion (GPT-6.2 Sol High Thinking + GLM-5.2 High)",
      }),
    ).toEqual({ main: "GPT-6.2 Sol High Thinking", sidekick: "GLM-5.2 High" });
    expect(devinFusionOf({ id: "fusion-odd", name: "Fusion odd" })).toBeUndefined();
    expect(devinFusionOf({ id: "swe-2-high", name: "SWE-2 High" })).toBeUndefined();
    expect(devinFusionOf({ id: "claude-x", name: "Fusion (A + B)" })).toBeUndefined();
  });

  it("marks Fusion models on read, leaving every other model alone", () => {
    expect(modelFusionOf(agent)).toBeTypeOf("function");
    expect(modelFusionOf({ id: "codex", command: ["codex"] })).toBeUndefined();
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "devin", {
      currentId: "adaptive",
      models: [
        { id: "adaptive", name: "Adaptive" },
        {
          id: "fusion-claude-opus-5-5-medium-sidekick-swe-2-medium",
          name: "Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)",
        },
      ],
    });
    const state = getAgentModelState(db, "devin", { fusionOf: modelFusionOf(agent) });
    expect(state.fetched?.models.map((model) => model.fusion)).toEqual([
      undefined,
      { main: "Claude Opus 5.5 Medium", sidekick: "SWE-2 Medium" },
    ]);
    db.close();
  });

  it("never marks manually added models as Fusion", () => {
    const db = openDatabase(":memory:");
    updateAgentModels(db, "devin", {
      custom: [{ id: "fusion-mine-sidekick-x", name: "Fusion (Mine + X)" }],
    });
    const state = getAgentModelState(db, "devin", { fusionOf: modelFusionOf(agent) });
    expect(state.custom[0]?.fusion).toBeUndefined();
    db.close();
  });
});
