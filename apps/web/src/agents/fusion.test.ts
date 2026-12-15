import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  fusionAxes,
  initialFusionPick,
  isFusionModel,
  sidekickAfterMainChange,
  type FusionModel,
} from "./fusion.ts";

const combo = (main: string, sidekick: string): FusionModel => ({
  id: `fusion-${main}-${sidekick}`,
  name: `Fusion (${main} + ${sidekick})`,
  fusion: { main, sidekick },
});

// 3 个主模型 × 3 个副模型,少了 (B, y) 这一个
const combos = [
  combo("A", "x"),
  combo("A", "y"),
  combo("B", "x"),
  combo("A", "z"),
  combo("B", "z"),
  combo("C", "x"),
  combo("C", "y"),
  combo("C", "z"),
];

describe("fusionAxes", () => {
  const axes = fusionAxes(combos);

  it("lists each side once, in the order it first appears", () => {
    expect(axes.mains).toEqual(["A", "B", "C"]);
    expect(axes.sidekicks).toEqual(["x", "y", "z"]);
  });

  it("knows which pairs exist and which sidekicks a main can take", () => {
    expect(axes.modelOf("A", "y")?.id).toBe("fusion-A-y");
    expect(axes.modelOf("B", "y")).toBeUndefined();
    expect(axes.sidekicksOf("B")).toEqual(["x", "z"]);
    expect(axes.sidekicksOf("nope")).toEqual([]);
  });
});

describe("initialFusionPick", () => {
  it("starts on the current combination, else on the first one", () => {
    expect(initialFusionPick(combos, "fusion-C-y")).toEqual({ main: "C", sidekick: "y" });
    expect(initialFusionPick(combos, "adaptive")).toEqual({ main: "A", sidekick: "x" });
    expect(initialFusionPick(combos, null)).toEqual({ main: "A", sidekick: "x" });
    expect(initialFusionPick([], null)).toBeNull();
  });
});

describe("sidekickAfterMainChange", () => {
  const axes = fusionAxes(combos);

  it("keeps the sidekick when the new main can take it, else falls to that main's first", () => {
    expect(sidekickAfterMainChange(axes, "C", "y")).toBe("y");
    expect(sidekickAfterMainChange(axes, "B", "y")).toBe("x");
    expect(sidekickAfterMainChange(axes, "nope", "y")).toBeNull();
  });
});

describe("isFusionModel", () => {
  it("is true only for models carrying a fusion pair", () => {
    const plain: AgentModel = { id: "a", name: "A" };
    expect(isFusionModel(combos[0])).toBe(true);
    expect(isFusionModel(plain)).toBe(false);
    expect(isFusionModel(undefined)).toBe(false);
  });
});
