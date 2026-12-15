import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { hermesModelGroup, hermesModelName, hermesProviderLabels } from "./hermes.ts";
import { modelGrouperOf, modelNamerOf } from "./index.ts";

describe("hermes model groups", () => {
  const agent = { id: "hermes", command: ["hermes", "acp"] };
  const reported: AgentModel[] = [
    { id: "auto:anthropic/claude-opus-4.6", name: "Auto · anthropic/claude-opus-4.6" },
    { id: "nous:nous/welcome", name: "Nous · free tier · nous/welcome" },
    {
      id: "openrouter:anthropic/claude-fable-5.2",
      name: "OpenRouter · anthropic/claude-fable-5.2",
    },
    {
      id: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
      name: "OpenRouter · nvidia/nemotron-3-ultra-550b-a55b:free",
    },
    { id: "opencode-go:deepseek-v4-pro", name: "OpenCode Go · deepseek-v4-pro" },
    { id: "bare", name: "Bare" },
    { id: "odd:model", name: "Something else" },
  ];

  it("cuts each provider's display name out of the model names, even when it contains the separator", () => {
    expect([...hermesProviderLabels(reported)]).toEqual([
      ["auto", "Auto"],
      ["nous", "Nous · free tier"],
      ["openrouter", "OpenRouter"],
      ["opencode-go", "OpenCode Go"],
    ]);
  });

  it("groups by that name, falling back to the provider id and leaving id-less providers ungrouped", () => {
    expect(reported.map((model) => hermesModelGroup(model, reported))).toEqual([
      "Auto",
      "Nous · free tier",
      "OpenRouter",
      "OpenRouter",
      "OpenCode Go",
      undefined,
      "odd",
    ]);
    expect(hermesModelGroup({ id: "nous:x", name: "x" }, reported)).toBe("Nous · free tier");
  });

  it("keeps only the model part of the name, and only when the name has the expected shape", () => {
    expect(reported.map(hermesModelName)).toEqual([
      "anthropic/claude-opus-4.6",
      "nous/welcome",
      "anthropic/claude-fable-5.2",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "deepseek-v4-pro",
      undefined,
      undefined,
    ]);
  });

  it("clusters the picker list by provider and groups manual models with their provider", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "hermes", { currentId: reported[0]!.id, models: reported });
    updateAgentModels(db, "hermes", {
      custom: [
        { id: "opencode-go:mine", name: "Mine" },
        { id: "bare-custom", name: "Bare custom" },
      ],
    });
    const state = getAgentModelState(db, "hermes", {
      groupOf: modelGrouperOf(agent),
      nameOf: modelNamerOf(agent),
    });
    const { models } = pickerModels(state);
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["Auto", "anthropic/claude-opus-4.6"],
      ["Nous · free tier", "nous/welcome"],
      ["OpenRouter", "anthropic/claude-fable-5.2"],
      ["OpenRouter", "nvidia/nemotron-3-ultra-550b-a55b:free"],
      ["OpenCode Go", "deepseek-v4-pro"],
      ["OpenCode Go", "Mine"],
      [undefined, "Bare"],
      [undefined, "Bare custom"],
      ["odd", "Something else"],
    ]);
    db.close();
  });
});
