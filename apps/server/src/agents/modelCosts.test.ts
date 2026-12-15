import { describe, expect, it } from "vite-plus/test";
import { freeModelsProbeOf, parseDevinFreeModels } from "./modelCosts.ts";

const sample = JSON.stringify({
  families: [
    {
      family_uid: "swe-2",
      variants: [
        { model_uid: "swe-2-medium", cost_tier: "Free" },
        { model_uid: "swe-2-medium-priority", cost_tier: "High cost" },
        { model_uid: "swe-2-high", cost_tier: "Free" },
      ],
    },
    { family_uid: "adaptive", variants: [{ model_uid: "adaptive" }] },
    {
      family_uid: "claude",
      variants: [{ model_uid: "claude-opus-5-5-medium", cost_tier: "High cost" }],
    },
    { family_uid: "odd", variants: "nope" },
  ],
});

describe("parseDevinFreeModels", () => {
  it("collects the models Devin itself marks Free, nothing else", () => {
    expect([...parseDevinFreeModels(sample)!]).toEqual(["swe-2-medium", "swe-2-high"]);
  });

  it("returns an empty set when nothing is free, and null for anything it does not recognise", () => {
    expect(parseDevinFreeModels(JSON.stringify({ families: [] }))?.size).toBe(0);
    expect(parseDevinFreeModels("not json")).toBeNull();
    expect(parseDevinFreeModels(JSON.stringify({ models: [] }))).toBeNull();
    expect(parseDevinFreeModels("")).toBeNull();
  });
});

describe("freeModelsProbeOf", () => {
  it("only applies to Devin", () => {
    expect(freeModelsProbeOf({ id: "devin", command: ["devin", "acp"] })).toBeTypeOf("function");
    expect(freeModelsProbeOf({ id: "mine", command: ["/bin/devin", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(freeModelsProbeOf({ id: "codex", command: ["codex"] })).toBeUndefined();
  });
});
