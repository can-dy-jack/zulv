import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { modelGrouperOf, modelNamerOf } from "./index.ts";
import { opencodeModelGroup, opencodeModelName, opencodeProviderNames } from "./opencode.ts";

describe("opencode model groups", () => {
  const agent = { id: "opencode", base: "opencode", command: ["opencode", "acp"] };
  const reported: AgentModel[] = [
    { id: "opencode/claude-opus-5-5", name: "coding / OpenCode / Claude Opus 5.5" },
    { id: "opencode/gpt-5.5", name: "coding / OpenCode / GPT-5.5" },
    { id: "opencode-go/glm-5.4", name: "OpenCode Go / GLM-5.4" },
    { id: "opencode-go/claude-haiku-5-5", name: "OpenCode Go / Claude Haiku 5.5" },
    { id: "opencode/claude-haiku-5-5", name: "coding / OpenCode / Claude Haiku 5.5" },
    { id: "openrouter/anthropic/claude-5", name: "OpenRouter / Claude / Instruct" },
    { id: "openrouter/x-ai/grok-5", name: "OpenRouter / Grok 5" },
    { id: "lonely/model", name: "Lonely / Model" },
    { id: "bare", name: "Bare" },
  ];

  it("derives provider display names from the shared prefix, even when they contain the separator", () => {
    expect([...opencodeProviderNames(reported)]).toEqual([
      ["opencode", "coding / OpenCode"],
      ["opencode-go", "OpenCode Go"],
      ["openrouter", "OpenRouter"],
      ["lonely", "Lonely"],
    ]);
  });

  it("groups by provider id with the display name, falling back to the id", () => {
    const groups = reported.map((model) => opencodeModelGroup(model, reported));
    expect(groups).toEqual([
      "coding / OpenCode",
      "coding / OpenCode",
      "OpenCode Go",
      "OpenCode Go",
      "coding / OpenCode",
      "OpenRouter",
      "OpenRouter",
      "Lonely",
      undefined,
    ]);
    expect(opencodeModelGroup({ id: "anthropic/claude", name: "claude" }, reported)).toBe(
      "anthropic",
    );
  });

  it("drops the provider prefix from the shown name only when it is known", () => {
    const names = reported.map((model) => opencodeModelName(model, reported));
    expect(names).toEqual([
      "Claude Opus 5.5",
      "GPT-5.5",
      "GLM-5.4",
      "Claude Haiku 5.5",
      "Claude Haiku 5.5",
      "Claude / Instruct",
      "Grok 5",
      "Model",
      undefined,
    ]);
  });

  it("clusters the picker list by provider and groups manual models with their provider", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "opencode", { currentId: "opencode/gpt-5.5", models: reported });
    updateAgentModels(db, "opencode", {
      custom: [
        { id: "opencode-go/my-model", name: "Mine" },
        { id: "bare-custom", name: "Bare custom" },
      ],
    });
    const state = getAgentModelState(db, "opencode", {
      groupOf: modelGrouperOf(agent),
      nameOf: modelNamerOf(agent),
    });
    const { models } = pickerModels(state);
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["coding / OpenCode", "Claude Opus 5.5"],
      ["coding / OpenCode", "GPT-5.5"],
      ["coding / OpenCode", "Claude Haiku 5.5"],
      ["OpenCode Go", "GLM-5.4"],
      ["OpenCode Go", "Claude Haiku 5.5"],
      ["OpenCode Go", "Mine"],
      ["OpenRouter", "Claude / Instruct"],
      ["OpenRouter", "Grok 5"],
      ["Lonely", "Model"],
      [undefined, "Bare"],
      [undefined, "Bare custom"],
    ]);
    db.close();
  });
});
