import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { modelGrouperOf } from "./index.ts";
import { piModelGroup } from "./pi.ts";

describe("pi model groups", () => {
  const agent = { id: "pi", kind: "pi", command: ["pi"] };
  const reported: AgentModel[] = [
    { id: "deepseek/deepseek-flash", name: "DeepSeek V4.1 Flash" },
    { id: "google/gemini-2.5-flash", name: "Gemini 2.5 Flash" },
    { id: "cc-switch-open-router/google/gemma-4-26b-a4b-it:free", name: "gemma" },
    { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro" },
    { id: "kimi-coding/k3", name: "Kimi K3" },
  ];

  it("uses a brand name for known providers and the provider id for the rest", () => {
    expect(reported.map((model) => piModelGroup(model.id))).toEqual([
      "DeepSeek",
      "Google",
      "cc-switch-open-router",
      "Google",
      "Kimi For Coding",
    ]);
    expect(piModelGroup("no-provider")).toBeUndefined();
  });

  it("clusters by provider and groups manual models with their provider", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "pi", { currentId: null, models: reported });
    updateAgentModels(db, "pi", {
      custom: [
        { id: "deepseek/mine", name: "Mine" },
        { id: "bare", name: "Bare" },
      ],
    });
    const { models } = pickerModels(
      getAgentModelState(db, "pi", { groupOf: modelGrouperOf(agent) }),
    );
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["DeepSeek", "DeepSeek V4.1 Flash"],
      ["DeepSeek", "Mine"],
      ["Google", "Gemini 2.5 Flash"],
      ["Google", "Gemini 2.5 Pro"],
      ["cc-switch-open-router", "gemma"],
      ["Kimi For Coding", "Kimi K3"],
      [undefined, "Bare"],
    ]);
    db.close();
  });
});
