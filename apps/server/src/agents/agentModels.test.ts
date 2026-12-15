import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { clusterByGroup } from "./agentModels.ts";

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
