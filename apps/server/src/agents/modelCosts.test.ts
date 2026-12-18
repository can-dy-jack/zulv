import { describe, expect, it } from "vite-plus/test";
import {
  modelCostsProbeOf,
  parseDevinCostSummary,
  parseDevinFreeModels,
  parseDevinModelCosts,
  parseKiroModelCosts,
  parseOmpModelCosts,
  parseOpencodeFreeModels,
  parseOpencodeModelCosts,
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
      id: "gpt-6.3-astra",
      modelID: "gpt-6.3-astra",
      providerID: "opencode",
      cost: [
        { input: 8, output: 40, cache: { read: 0.4, write: 10 } },
        {
          tier: { type: "context", size: 272000 },
          input: 16,
          output: 60,
          cache: { read: 0.8, write: 20 },
        },
      ],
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

describe("parseOpencodeFreeModels & parseOpencodeModelCosts", () => {
  it("collects zero-cost models of opencode's own hosted providers and extracts base paid rates", () => {
    const info = parseOpencodeModelCosts(opencodeSample)!;
    expect([...info.free]).toEqual([
      "opencode/big-pickle",
      "opencode/flint-v1.1-free",
      "opencode-go/beam-contributor",
    ]);
    expect(info.pricing.get("opencode/gpt-5.5")).toEqual({
      tier: "medium",
      input: 1.25,
      cacheRead: 0.125,
      output: 10,
    });
    expect(info.pricing.get("opencode/gpt-6.3-astra")).toEqual({
      tier: "high",
      input: 8,
      cacheRead: 0.4,
      cacheWrite: 10,
      output: 40,
    });
    expect(info.pricing.has("opencode/big-pickle")).toBe(false);
    expect(info.pricing.has("ollama/llama3")).toBe(false);
  });

  it("returns null while the list is still empty or for anything it does not recognise", () => {
    expect(parseOpencodeFreeModels(JSON.stringify({ data: [] }))).toBeNull();
    expect(parseOpencodeFreeModels("<!doctype html>")).toBeNull();
    expect(parseOpencodeFreeModels(JSON.stringify({ models: [] }))).toBeNull();
  });

  it("returns an empty free set when a non-empty list has nothing free", () => {
    const paid = JSON.stringify({
      data: [{ id: "m", providerID: "opencode", cost: [{ input: 1, output: 2 }] }],
    });
    expect(parseOpencodeFreeModels(paid)?.size).toBe(0);
  });
});

describe("parseOmpModelCosts", () => {
  it("parses get_available_models RPC responses into provider/id pricing", () => {
    const raw = JSON.stringify({
      id: "1",
      type: "response",
      command: "get_available_models",
      success: true,
      data: {
        models: [
          {
            provider: "amazon-bedrock",
            id: "anthropic.claude-3-5-sonnet",
            cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
          },
          {
            provider: "deepseek",
            id: "deepseek-chat",
            cost: { input: 0.14, output: 0.28, cacheRead: 0.014, cacheWrite: 0 },
          },
          {
            provider: "ollama",
            id: "qwen",
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      },
    });
    const info = parseOmpModelCosts(raw)!;
    expect(info.pricing.get("amazon-bedrock/anthropic.claude-3-5-sonnet")).toEqual({
      tier: "high",
      input: 3,
      cacheRead: 0.3,
      cacheWrite: 3.75,
      output: 15,
    });
    expect(info.pricing.get("deepseek/deepseek-chat")).toEqual({
      tier: "low",
      input: 0.14,
      cacheRead: 0.014,
      output: 0.28,
    });
    expect(info.pricing.has("ollama/qwen")).toBe(false);
    expect(parseOmpModelCosts("not json")).toBeNull();
  });
});

describe("parseKiroModelCosts", () => {
  it("parses Kiro credit multipliers and assigns tiers", () => {
    const raw = JSON.stringify({
      models: [
        { model_id: "qwen3-coder-next", rate_multiplier: 0.05, rate_unit: "Credit" },
        { model_id: "auto", rate_multiplier: 1.0, rate_unit: "Credit" },
        { model_id: "claude-sonnet-4.5", rate_multiplier: 1.3, rate_unit: "Credit" },
        { model_id: "bad", rate_multiplier: 0 },
      ],
    });
    const info = parseKiroModelCosts(raw)!;
    expect(info.pricing.get("qwen3-coder-next")).toEqual({
      tier: "low",
      multiplier: 0.05,
      multiplierUnit: "Credit",
    });
    expect(info.pricing.get("auto")).toEqual({
      tier: "medium",
      multiplier: 1,
      multiplierUnit: "Credit",
    });
    expect(info.pricing.get("claude-sonnet-4.5")).toEqual({
      tier: "high",
      multiplier: 1.3,
      multiplierUnit: "Credit",
    });
    expect(info.pricing.has("bad")).toBe(false);
    expect(parseKiroModelCosts("not json")).toBeNull();
  });
});

describe("modelCostsProbeOf", () => {
  it("applies to Devin, opencode, omp, and Kiro only", () => {
    expect(modelCostsProbeOf({ id: "opencode", command: ["opencode", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(modelCostsProbeOf({ id: "devin", command: ["devin", "acp"] })).toBeTypeOf("function");
    expect(modelCostsProbeOf({ id: "mine", command: ["/bin/devin", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(modelCostsProbeOf({ id: "omp", command: ["omp", "acp"] })).toBeTypeOf("function");
    expect(modelCostsProbeOf({ id: "kiro", command: ["kiro-cli", "acp"] })).toBeTypeOf("function");
    expect(
      modelCostsProbeOf({ id: "my-kiro", command: ["/usr/local/bin/kiro-cli", "acp"] }),
    ).toBeTypeOf("function");
    expect(modelCostsProbeOf({ id: "codex", command: ["codex"] })).toBeUndefined();
  });
});
