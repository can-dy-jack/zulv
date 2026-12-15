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
import { junieModelName } from "./junie.ts";

describe("junie model names", () => {
  const agent = { id: "junie", base: "junie", command: ["junie", "--acp=true"] };
  const reported: AgentModel[] = [
    { id: "mix.normal", name: "Normal", group: "Default" },
    { id: "v1:12:jetbrains-ai:claude-opus-5-5", name: "Claude Opus 5.5", group: "JetBrains AI" },
    {
      id: "v1:14:byok:anthropic:claude-opus-5-5",
      name: "Anthropic · Claude Opus 5.5",
      group: "Anthropic",
    },
    {
      id: "v1:15:byok:openrouter:claude-opus-5-5",
      name: "OpenRouter · Claude Opus 5.5",
      group: "OpenRouter",
    },
    { id: "v1:11:byok:openai:gpt-6-sol", name: "Anthropic · GPT-6 Sol", group: "OpenAI" },
    { id: "plain", name: "Plain" },
  ];

  it("drops the group prefix from the name only when the name starts with its own group", () => {
    expect(reported.map(junieModelName)).toEqual([
      undefined,
      undefined,
      "Claude Opus 5.5",
      "Claude Opus 5.5",
      undefined,
      undefined,
    ]);
  });

  it("only renames, keeping the groups the agent reported", () => {
    expect(modelGrouperOf(agent)).toBeUndefined();
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "junie", { currentId: "mix.normal", models: reported });
    updateAgentModels(db, "junie", { custom: [{ id: "mine", name: "OpenRouter · Mine" }] });
    const { models } = pickerModels(
      getAgentModelState(db, "junie", { nameOf: modelNamerOf(agent) }),
    );
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["Default", "Normal"],
      ["JetBrains AI", "Claude Opus 5.5"],
      ["Anthropic", "Claude Opus 5.5"],
      ["OpenRouter", "Claude Opus 5.5"],
      ["OpenAI", "Anthropic · GPT-6 Sol"],
      [undefined, "Plain"],
      [undefined, "OpenRouter · Mine"],
    ]);
    db.close();
  });
});
