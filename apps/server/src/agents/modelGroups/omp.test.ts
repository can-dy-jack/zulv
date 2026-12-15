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
import { ompModelGroup } from "./omp.ts";

describe("omp model groups", () => {
  const agent = { id: "omp", kind: "acp", command: ["omp", "acp"] };
  const reported: AgentModel[] = [
    { id: "amazon-bedrock/anthropic.claude-3-5-haiku-20241022-v1:0", name: "Claude Haiku 3.5" },
    { id: "amazon-bedrock/eu.anthropic.claude-sonnet-5", name: "Claude Sonnet 5 (EU)" },
    { id: "bedrock-mantle/openai.gpt-5.5", name: "GPT-5.5" },
    { id: "devin/claude-haiku-5-5", name: "Claude Haiku 5.5" },
    { id: "devin/swe-1-6", name: "SWE-1.6" },
  ];

  it("uses a brand name for known providers (omp's own included) and the provider id for the rest", () => {
    expect(reported.map((model) => ompModelGroup(model.id))).toEqual([
      "Amazon Bedrock",
      "Amazon Bedrock",
      "bedrock-mantle",
      "Devin",
      "Devin",
    ]);
    expect(ompModelGroup("no-provider")).toBeUndefined();
  });

  it("clusters by provider and groups manual models with their provider", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "omp", { currentId: "devin/swe-1-6", models: reported });
    updateAgentModels(db, "omp", {
      custom: [
        { id: "devin/mine", name: "Mine" },
        { id: "bare", name: "Bare" },
      ],
    });
    const { models } = pickerModels(
      getAgentModelState(db, "omp", { groupOf: modelGrouperOf(agent) }),
    );
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["Amazon Bedrock", "Claude Haiku 3.5"],
      ["Amazon Bedrock", "Claude Sonnet 5 (EU)"],
      ["bedrock-mantle", "GPT-5.5"],
      ["Devin", "Claude Haiku 5.5"],
      ["Devin", "SWE-1.6"],
      ["Devin", "Mine"],
      [undefined, "Bare"],
    ]);
    db.close();
  });
});
