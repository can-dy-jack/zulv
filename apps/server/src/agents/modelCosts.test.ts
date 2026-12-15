import { describe, expect, it } from "vite-plus/test";
import { freeModelsProbeOf, parseDevinFreeModels, parseOpencodeFreeModels } from "./modelCosts.ts";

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

describe("freeModelsProbeOf", () => {
  it("applies to Devin and opencode only", () => {
    expect(freeModelsProbeOf({ id: "opencode", command: ["opencode", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(freeModelsProbeOf({ id: "devin", command: ["devin", "acp"] })).toBeTypeOf("function");
    expect(freeModelsProbeOf({ id: "mine", command: ["/bin/devin", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(freeModelsProbeOf({ id: "codex", command: ["codex"] })).toBeUndefined();
  });
});
