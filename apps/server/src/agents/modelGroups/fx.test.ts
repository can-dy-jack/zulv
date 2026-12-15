import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import {
  getAgentModelState,
  pickerModels,
  saveFetchedModels,
  updateAgentModels,
} from "../agentModels.ts";
import { fxModelGroup, fxModelName } from "./fx.ts";
import { modelGrouperOf, modelNamerOf } from "./index.ts";

describe("fx model groups", () => {
  const agent = { id: "fx", command: ["fx", "acp"] };
  const router: AgentModel[] = [
    { id: "croli-bridge/DeepSeek-V4.1-Flash", name: "croli-bridge/DeepSeek-V4.1-Flash" },
    { id: "croli-bridge/claude-opus-5.5", name: "croli-bridge/claude-opus-5.5" },
    { id: "token-sensenova/glm-5.2", name: "token-sensenova/glm-5.2" },
    { id: "google/gemini-4-neon", name: "Gemini 4 Neon" },
    { id: "zai/glm-5.3-flash", name: "zai/glm-5.3-flash" },
    { id: "token-sensenova/kimi-k3", name: "token-sensenova/kimi-k3" },
  ];

  it("groups by the id prefix with a brand name when known", () => {
    expect(router.map((model) => fxModelGroup(model.id))).toEqual([
      "croli-bridge",
      "croli-bridge",
      "token-sensenova",
      "Google",
      "Z.AI",
      "token-sensenova",
    ]);
  });

  it("leaves bare ids ungrouped", () => {
    for (const id of ["gemini-4-hydrogen", "qwen2.5:1.5b", "gpt-5-codex"])
      expect(fxModelGroup(id)).toBeUndefined();
  });

  it("drops the prefix from the shown name only when the name starts with it", () => {
    expect(router.map(fxModelName)).toEqual([
      "DeepSeek-V4.1-Flash",
      "claude-opus-5.5",
      "glm-5.2",
      undefined,
      "glm-5.3-flash",
      "kimi-k3",
    ]);
    expect(fxModelName({ id: "bare", name: "Bare" })).toBeUndefined();
  });

  it("clusters the picker list by prefix and groups manual models with their prefix", () => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "fx", { currentId: "croli-bridge/claude-opus-5.5", models: router });
    updateAgentModels(db, "fx", {
      custom: [
        { id: "croli-bridge/mine", name: "Mine" },
        { id: "bare", name: "Bare" },
      ],
    });
    const state = getAgentModelState(db, "fx", {
      groupOf: modelGrouperOf(agent),
      nameOf: modelNamerOf(agent),
    });
    const { models } = pickerModels(state);
    expect(models.map((model) => [model.group, model.name])).toEqual([
      ["croli-bridge", "DeepSeek-V4.1-Flash"],
      ["croli-bridge", "claude-opus-5.5"],
      ["croli-bridge", "Mine"],
      ["token-sensenova", "glm-5.2"],
      ["token-sensenova", "kimi-k3"],
      ["Google", "Gemini 4 Neon"],
      ["Z.AI", "glm-5.3-flash"],
      [undefined, "Bare"],
    ]);
    db.close();
  });
});
