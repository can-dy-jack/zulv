import { describe, expect, it } from "vite-plus/test";
import { acpModelCatalog, parseTokenCount } from "./acpAdapter.ts";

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
