import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { commandCodeModelGroup } from "./commandcode.ts";
import { modelGrouperOf } from "./index.ts";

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
