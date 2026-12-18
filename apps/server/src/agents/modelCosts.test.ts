import { describe, expect, it } from "vite-plus/test";
import {
  modelCostsProbeOf,
  parseDevinCostSummary,
  parseDevinFreeModels,
  parseDevinModelCosts,
  parseOpencodeFreeModels,
} from "./modelCosts.ts";

const sample = JSON.stringify({
  families: [
    {
      family_uid: "swe-2",
      variants: [
        { model_uid: "swe-2-medium", cost_tier: "Free" },
        {
          model_uid: "swe-2-medium-priority",
          cost_tier: "Med cost",
          cost_summary: "$0.5 / 1M Input · $0.05 / 1M Cached input · $2.5 / 1M Output",
        },
        { model_uid: "swe-2-high", cost_tier: "Free" },
        {
          model_uid: "swe-2-flash-priority",
          cost_tier: "Low cost",
          cost_summary: "$0.1 / 1M Input · $0.01 / 1M Cached input · $0.5 / 1M Output",
        },
      ],
    },
    {
      family_uid: "adaptive",
      variants: [
        {
          model_uid: "adaptive",
          cost_summary: "$0.5 / 1M Input · $0.1 / 1M Cached input · $2 / 1M Output",
        },
      ],
    },
    {
      family_uid: "claude",
      variants: [
        {
          model_uid: "claude-opus-5-5-medium",
          cost_tier: "High cost",
          cost_summary: "$4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output",
        },
      ],
    },
    {
      family_uid: "fusion",
      variants: [
        {
          model_uid: "fusion-opus-sidekick-swe-2",
          cost_tier: "High cost",
          cost_summary: "$4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output · Sidekick: Free",
        },
        {
          model_uid: "fusion-opus-sidekick-luna",
          cost_tier: "High cost",
          cost_summary:
            "$4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output · $0.1 / 1M Sidekick input · $0.01 / 1M Sidekick cached input · $0.5 / 1M Sidekick output",
        },
      ],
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

describe("parseDevinCostSummary & parseDevinModelCosts", () => {
  it("parses tiers, token rates, free sidekicks, and paid sidekicks", () => {
    const info = parseDevinModelCosts(sample)!;
    expect([...info.free]).toEqual(["swe-2-medium", "swe-2-high"]);
    expect(info.pricing.has("swe-2-medium")).toBe(false);
    expect(info.pricing.get("swe-2-flash-priority")).toEqual({
      tier: "low",
      input: 0.1,
      cacheRead: 0.01,
      output: 0.5,
    });
    expect(info.pricing.get("swe-2-medium-priority")).toEqual({
      tier: "medium",
      input: 0.5,
      cacheRead: 0.05,
      output: 2.5,
    });
    expect(info.pricing.get("adaptive")).toEqual({
      input: 0.5,
      cacheRead: 0.1,
      output: 2,
    });
    expect(info.pricing.get("claude-opus-5-5-medium")).toEqual({
      tier: "high",
      input: 4,
      cacheRead: 0.2,
      output: 20,
    });
    expect(info.pricing.get("fusion-opus-sidekick-swe-2")).toEqual({
      tier: "high",
      input: 4,
      cacheRead: 0.2,
      output: 20,
      sidekickFree: true,
    });
    expect(info.pricing.get("fusion-opus-sidekick-luna")).toEqual({
      tier: "high",
      input: 4,
      cacheRead: 0.2,
      output: 20,
      sidekick: { input: 0.1, cacheRead: 0.01, output: 0.5 },
    });
  });

  it("returns undefined when neither tier nor valid summary exists", () => {
    expect(parseDevinCostSummary(undefined, "Free")).toBeUndefined();
    expect(parseDevinCostSummary("unrecognized text", undefined)).toBeUndefined();
    expect(parseDevinCostSummary(undefined, "High cost")).toEqual({ tier: "high" });
  });
});

const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } };
const opencodeSample = JSON.stringify({
  location: { directory: "/tmp" },
  data: [
    { id: "big-pickle", modelID: "big-pickle", providerID: "opencode", cost: [zero] },
    { id: "flint-v1.1-free", modelID: "flint-v1.1-free", providerID: "opencode", cost: [zero] },
    {
      id: "beam-contributor",
      modelID: "beam-contributor",
      providerID: "opencode-go",
      cost: [zero],
    },
    {
      id: "gpt-5.5",
      modelID: "gpt-5.5",
      providerID: "opencode",
      cost: [{ input: 1.25, output: 10, cache: { read: 0.125, write: 0 } }],
    },
    {
      id: "tiered",
      modelID: "tiered",
      providerID: "opencode",
      cost: [
        zero,
        { tier: { type: "context", size: 200000 }, input: 2, output: 8, cache: zero.cache },
      ],
    },
    {
      id: "cached",
      modelID: "cached",
      providerID: "opencode",
      cost: [{ ...zero, cache: { read: 0.1, write: 0 } }],
    },
    { id: "no-cost", modelID: "no-cost", providerID: "opencode", cost: [] },
    { id: "llama3", modelID: "llama3", providerID: "ollama", cost: [zero] },
  ],
});

describe("parseOpencodeFreeModels", () => {
  it("collects zero-cost models of opencode's own hosted providers, as ACP ids", () => {
    expect([...parseOpencodeFreeModels(opencodeSample)!]).toEqual([
      "opencode/big-pickle",
      "opencode/flint-v1.1-free",
      "opencode-go/beam-contributor",
    ]);
  });

  it("returns null while the list is still empty or for anything it does not recognise", () => {
    expect(parseOpencodeFreeModels(JSON.stringify({ data: [] }))).toBeNull();
    expect(parseOpencodeFreeModels("<!doctype html>")).toBeNull();
    expect(parseOpencodeFreeModels(JSON.stringify({ models: [] }))).toBeNull();
  });

  it("returns an empty set when a non-empty list has nothing free", () => {
    const paid = JSON.stringify({
      data: [{ id: "m", providerID: "opencode", cost: [{ input: 1, output: 2 }] }],
    });
    expect(parseOpencodeFreeModels(paid)?.size).toBe(0);
  });
});

describe("modelCostsProbeOf", () => {
  it("applies to Devin and opencode only", () => {
    expect(modelCostsProbeOf({ id: "opencode", command: ["opencode", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(modelCostsProbeOf({ id: "devin", command: ["devin", "acp"] })).toBeTypeOf("function");
    expect(modelCostsProbeOf({ id: "mine", command: ["/bin/devin", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(modelCostsProbeOf({ id: "codex", command: ["codex"] })).toBeUndefined();
  });
});
