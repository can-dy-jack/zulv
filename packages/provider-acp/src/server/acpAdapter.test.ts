import { describe, expect, it } from "vite-plus/test";
import {
  acpContextSize,
  acpModelCatalog,
  parseCacheUsage,
  parseTokenCount,
  parseTurnUsage,
} from "./acpAdapter.ts";

describe("parseTokenCount", () => {
  it("reads the usual ways of writing a context size", () => {
    expect(parseTokenCount("200k")).toBe(200_000);
    expect(parseTokenCount("1M")).toBe(1_000_000);
    expect(parseTokenCount(" 1.5m ")).toBe(1_500_000);
    expect(parseTokenCount("200000")).toBe(200_000);
    expect(parseTokenCount("128K tokens")).toBe(128_000);
  });

  it("refuses anything that is not a size", () => {
    expect(parseTokenCount("on")).toBeNull();
    expect(parseTokenCount("fast")).toBeNull();
    expect(parseTokenCount("8")).toBeNull();
    expect(parseTokenCount(undefined)).toBeNull();
    expect(parseTokenCount("")).toBeNull();
  });
});

const model = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "a",
  options: [
    { value: "a", name: "A" },
    { value: "b", name: "B" },
  ],
};

describe("acpModelCatalog", () => {
  it("attaches the context sizes and thinking levels to the current model only", () => {
    const catalog = acpModelCatalog({
      configOptions: [
        model,
        {
          id: "context_size",
          name: "Context Size",
          category: "model_config",
          type: "select",
          currentValue: "1m",
          options: [
            { value: "1m", name: "1M" },
            { value: "200k", name: "200K" },
          ],
        },
        {
          id: "effort",
          category: "thought_level",
          type: "select",
          currentValue: "low",
          options: [{ value: "low", name: "Low" }],
        },
      ],
    });
    expect(catalog.models.find((entry) => entry.id === "a")?.capabilities).toEqual({
      thinkingLevels: [{ id: "low", name: "Low" }],
      contextWindows: [200_000, 1_000_000],
      contextWindow: 1_000_000,
    });
    expect(catalog.models.find((entry) => entry.id === "b")?.capabilities).toBeUndefined();
  });

  it("ignores model_config options that are not a context size", () => {
    const catalog = acpModelCatalog({
      configOptions: [
        model,
        {
          id: "fast",
          name: "Fast mode",
          category: "model_config",
          type: "select",
          currentValue: "off",
          options: [
            { value: "on", name: "On" },
            { value: "off", name: "Off" },
          ],
        },
        {
          id: "context_mode",
          name: "Context handling",
          category: "model_config",
          type: "select",
          currentValue: "auto",
          options: [{ value: "auto", name: "Auto" }],
        },
      ],
    });
    expect(catalog.models.every((entry) => entry.capabilities === undefined)).toBe(true);
  });
});

describe("acpContextSize", () => {
  it("reads the current model's size from the _meta extension (grok)", () => {
    expect(
      acpContextSize({
        models: {
          currentModelId: "b",
          availableModels: [
            { modelId: "a", _meta: { totalContextTokens: 128_000 } },
            { modelId: "b", _meta: { totalContextTokens: 256_000 } },
          ],
        },
      }),
    ).toBe(256_000);
  });

  it("takes the first size that reports one when the current model is unknown", () => {
    expect(
      acpContextSize({
        models: {
          availableModels: [
            { modelId: "a" },
            { modelId: "b", _meta: { totalContextTokens: 256_000 } },
          ],
        },
      }),
    ).toBe(256_000);
  });

  it("is null without models or without the extension", () => {
    expect(acpContextSize(null)).toBeNull();
    expect(acpContextSize({ configOptions: [model] })).toBeNull();
    expect(
      acpContextSize({
        models: { currentModelId: "a", availableModels: [{ modelId: "a" }] },
      }),
    ).toBeNull();
    expect(
      acpContextSize({
        models: {
          currentModelId: "a",
          availableModels: [{ modelId: "a", _meta: { totalContextTokens: 0 } }],
        },
      }),
    ).toBeNull();
  });
});

describe("parseCacheUsage", () => {
  it("reads input and cache counts from the prompt usage", () => {
    expect(
      parseCacheUsage({
        totalTokens: 53_000,
        inputTokens: 35_000,
        outputTokens: 12_000,
        cachedReadTokens: 5_000,
        cachedWriteTokens: 1_000,
      }),
    ).toEqual({ input: 35_000, read: 5_000, write: 1_000 });
    expect(parseCacheUsage({ inputTokens: 10, cachedReadTokens: 0 })).toEqual({
      input: 10,
      read: 0,
    });
  });
  it("is undefined when the agent does not report enough to compute a rate", () => {
    expect(parseCacheUsage(undefined)).toBeUndefined();
    expect(parseCacheUsage(null)).toBeUndefined();
    expect(parseCacheUsage({ inputTokens: 10 })).toBeUndefined();
    expect(parseCacheUsage({ cachedReadTokens: 10 })).toBeUndefined();
    expect(parseCacheUsage({ inputTokens: 10, cachedReadTokens: null })).toBeUndefined();
    expect(parseCacheUsage({ inputTokens: -1, cachedReadTokens: 5 })).toBeUndefined();
  });
});

describe("parseTurnUsage", () => {
  it("maps the codex-acp prompt usage onto non-overlapping counts", () => {
    expect(
      parseTurnUsage({
        totalTokens: 73_543,
        inputTokens: 603,
        cachedReadTokens: 72_448,
        cachedWriteTokens: 0,
        outputTokens: 492,
        thoughtTokens: 324,
      }),
    ).toEqual({ input: 603, cacheRead: 72_448, cacheWrite: 0, output: 492, reasoning: 324 });
  });
  it("treats missing optional counts as zero and reads grok's cache write name", () => {
    expect(parseTurnUsage({ inputTokens: 10, outputTokens: 2 })).toEqual({
      input: 10,
      cacheRead: 0,
      cacheWrite: 0,
      output: 2,
      reasoning: 0,
    });
    expect(
      parseTurnUsage({ inputTokens: 1, outputTokens: 1, cacheCreationTokens: 7 })?.cacheWrite,
    ).toBe(7);
  });
  it("is undefined unless the agent really reported input and output", () => {
    expect(parseTurnUsage(undefined)).toBeUndefined();
    expect(parseTurnUsage(null)).toBeUndefined();
    expect(parseTurnUsage({ inputTokens: 10 })).toBeUndefined();
    expect(parseTurnUsage({ outputTokens: 10 })).toBeUndefined();
    expect(parseTurnUsage({ inputTokens: -1, outputTokens: 1 })).toBeUndefined();
    expect(
      parseTurnUsage({ inputTokens: 1, outputTokens: 1, cachedReadTokens: "x" }),
    ).toBeUndefined();
  });
});

describe("acpModelCatalog groups", () => {
  it("carries the display name of grouped select options onto each model", () => {
    const catalog = acpModelCatalog({
      configOptions: [
        {
          ...model,
          options: [
            { group: "anthropic", name: "Anthropic", options: [{ value: "a", name: "A" }] },
            { group: "openai", options: [{ value: "b", name: "B" }] },
            { value: "c", name: "C" },
          ],
        },
      ],
    });
    expect(catalog.models).toEqual([
      { id: "a", name: "A", group: "Anthropic" },
      { id: "b", name: "B", group: "openai" },
      { id: "c", name: "C" },
    ]);
  });

  it("leaves flat options and the legacy models state ungrouped", () => {
    expect(acpModelCatalog({ configOptions: [model] }).models.every((m) => !("group" in m))).toBe(
      true,
    );
    expect(
      acpModelCatalog({ models: { availableModels: [{ modelId: "x", name: "X" }] } }).models,
    ).toEqual([{ id: "x", name: "X" }]);
  });
});
