import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import { getAgentModelState, saveFetchedModels, updateAgentModels } from "../agentModels.ts";
import { devinModelName } from "./devin.ts";
import { modelNamerOf } from "./index.ts";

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
