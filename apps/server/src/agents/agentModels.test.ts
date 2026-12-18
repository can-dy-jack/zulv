import type { AgentModel, ModelAllowance } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../persistence/db.ts";
import { clusterByGroup, getAgentModelState, saveFetchedModels } from "./agentModels.ts";

const m = (id: string, group?: string): AgentModel => ({
  id,
  name: id,
  ...(group === undefined ? {} : { group }),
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

describe("saveFetchedModels allowances", () => {
  const catalog = {
    currentId: null,
    models: [
      { id: "opencode-go/kimi-k3", name: "Kimi K3" },
      { id: "opencode/gpt-5.5", name: "GPT-5.5" },
    ],
  };
  const allowanceOf = (allowances?: ReadonlyMap<string, ModelAllowance> | null) => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "opencode", catalog, null, allowances);
    const result = getAgentModelState(db, "opencode").fetched?.models.map(
      (model) => model.allowance,
    );
    db.close();
    return result;
  };
  const kimi: ModelAllowance = { level: "heavy", requestsPer5h: 118 };

  it("attaches the allowance only to the models the provider listed", () => {
    expect(allowanceOf(new Map([["opencode-go/kimi-k3", kimi]]))).toEqual([kimi, undefined]);
  });

  it("attaches nothing when the provider could not say", () => {
    expect(allowanceOf(null)).toEqual([undefined, undefined]);
    expect(allowanceOf()).toEqual([undefined, undefined]);
  });
});

describe("saveFetchedModels free flags", () => {
  const catalog = {
    currentId: null,
    models: [
      { id: "swe-2-medium", name: "SWE-2 Medium" },
      { id: "swe-2-medium-priority", name: "SWE-2 Medium Priority" },
    ],
  };
  const freeOf = (free?: ReadonlySet<string> | null) => {
    const db = openDatabase(":memory:");
    saveFetchedModels(db, "devin", catalog, free);
    const flags = getAgentModelState(db, "devin").fetched?.models.map((model) => model.free);
    db.close();
    return flags;
  };

  it("flags only the models the provider said are free", () => {
    expect(freeOf(new Set(["swe-2-medium", "unknown"]))).toEqual([true, undefined]);
  });

  it("flags nothing when the provider could not say, or said nothing is free", () => {
    expect(freeOf(null)).toEqual([undefined, undefined]);
    expect(freeOf()).toEqual([undefined, undefined]);
    expect(freeOf(new Set())).toEqual([undefined, undefined]);
  });
});

describe("saveFetchedModels pricing", () => {
  const catalog = {
    currentId: null,
    models: [
      { id: "swe-2-medium", name: "SWE-2 Medium" },
      { id: "swe-2-medium-priority", name: "SWE-2 Medium Priority" },
    ],
  };

  it("persists pricing metadata for matched models only", () => {
    const db = openDatabase(":memory:");
    const pricing = new Map([
      [
        "swe-2-medium-priority",
        { tier: "medium" as const, input: 0.5, cacheRead: 0.05, output: 2.5 },
      ],
      ["unknown", { tier: "high" as const, input: 10, output: 50 }],
    ]);
    saveFetchedModels(db, "devin", catalog, new Set(["swe-2-medium"]), null, pricing);
    const models = getAgentModelState(db, "devin").fetched?.models ?? [];
    db.close();
    expect(models.map((model) => ({ free: model.free, pricing: model.pricing }))).toEqual([
      { free: true, pricing: undefined },
      {
        free: undefined,
        pricing: { tier: "medium", input: 0.5, cacheRead: 0.05, output: 2.5 },
      },
    ]);
  });
});
