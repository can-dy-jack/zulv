import { describe, expect, it } from "vite-plus/test";
import { clusterByGroup, modelHeadings, sameModelGroup } from "./modelGroups.ts";

const m = (id: string, group?: string) => ({ id, ...(group === undefined ? {} : { group }) });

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

describe("sameModelGroup", () => {
  it("treats ungrouped models as one group", () => {
    expect(sameModelGroup(m("a"), m("b"))).toBe(true);
    expect(sameModelGroup(m("a", "A"), m("b", "A"))).toBe(true);
    expect(sameModelGroup(m("a", "A"), m("b"))).toBe(false);
    expect(sameModelGroup(m("a", "A"), m("b", "B"))).toBe(false);
  });
});

describe("modelHeadings", () => {
  it("puts a heading before each run of models in the same group", () => {
    const headings = modelHeadings(
      [m("a", "Anthropic"), m("b", "Anthropic"), m("c", "OpenAI"), m("d")],
      "Other",
    );
    expect([...headings]).toEqual([
      ["a", "Anthropic"],
      ["c", "OpenAI"],
      ["d", "Other"],
    ]);
  });

  it("adds no headings when no model is grouped or the list is empty", () => {
    expect(modelHeadings([m("a"), m("b")], "Other").size).toBe(0);
    expect(modelHeadings([], "Other").size).toBe(0);
  });
});
