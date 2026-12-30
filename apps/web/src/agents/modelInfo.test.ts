import type { AgentInfo, AgentList, AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  effectiveSpeed,
  fasterSpeedLabel,
  compactPricingRates,
  contextSizeLabel,
  effectiveThinkingLevel,
  effectiveUltracode,
  formatMultiplier,
  formatTokens,
  formatUsd,
  imagesBlocked,
  modelGroupLabel,
  pricingRowTag,
  pricingTierSymbol,
  selectableThinkingLevels,
  selectedModel,
  supportsImageInput,
  supportsImageOutput,
  supportsUltracode,
  thinkingLevelLabel,
  thinkingSupport,
} from "./modelInfo.ts";

const model = (capabilities?: AgentModel["capabilities"]): AgentModel => ({
  id: "m",
  name: "M",
  ...(capabilities === undefined ? {} : { capabilities }),
});

describe("ultracode", () => {
  it("only counts as supported when the model is known to support it", () => {
    expect(supportsUltracode(model({ ultracode: true }))).toBe(true);
    expect(supportsUltracode(model({ ultracode: false }))).toBe(false);
    expect(supportsUltracode(model({}))).toBe(false);
    expect(supportsUltracode(undefined)).toBe(false);
  });

  it("is off when the thread asked for it but the current model cannot", () => {
    expect(effectiveUltracode(model({ ultracode: true }), true)).toBe(true);
    expect(effectiveUltracode(model({ ultracode: true }), false)).toBe(false);
    expect(effectiveUltracode(model({ ultracode: false }), true)).toBe(false);
    expect(effectiveUltracode(undefined, true)).toBe(false);
  });
});

describe("formatTokens", () => {
  it("writes K and M, trimming trailing zeros", () => {
    expect(formatTokens(200_000)).toBe("200K");
    expect(formatTokens(128_000)).toBe("128K");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(1_048_576)).toBe("1M");
    expect(formatTokens(1_500_000)).toBe("1.5M");
    expect(formatTokens(262_144)).toBe("262K");
    expect(formatTokens(512)).toBe("512");
  });
});

describe("pricing formatting", () => {
  it("formats USD rates cleanly and maps cost tiers to symbols", () => {
    expect(formatUsd(4)).toBe("$4");
    expect(formatUsd(0.5)).toBe("$0.5");
    expect(formatUsd(0.05)).toBe("$0.05");
    expect(formatUsd(0.01)).toBe("$0.01");
    expect(pricingTierSymbol("low")).toBe("$");
    expect(pricingTierSymbol("medium")).toBe("$$");
    expect(pricingTierSymbol("high")).toBe("$$$");
    expect(formatMultiplier(1)).toBe("1x");
    expect(formatMultiplier(0.25)).toBe("0.25x");
    expect(formatMultiplier(1.3)).toBe("1.3x");
    expect(
      pricingRowTag({
        id: "kiro",
        name: "Kiro",
        pricing: { tier: "high", multiplier: 1.3, multiplierUnit: "Credit" },
      }),
    ).toEqual({ label: "1.3x", tier: "high" });
    expect(
      pricingRowTag({
        id: "opus",
        name: "Opus",
        pricing: { tier: "high", input: 4, output: 20 },
      }),
    ).toEqual({ label: "$$$", tier: "high" });
    expect(
      pricingRowTag({
        id: "opencode-go/deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        allowance: { level: "light", requestsPer5h: 3200 },
        pricing: { tier: "low", input: 0.15, output: 0.6 },
      }),
    ).toBeNull();
  });

  it("summarizes compact pricing rates or falls back to tier symbol", () => {
    expect(
      compactPricingRates({
        id: "opus",
        name: "Opus",
        pricing: { tier: "high", input: 4, cacheRead: 0.2, output: 20 },
      }),
    ).toBe("$4 / $20 / 1M");
    expect(compactPricingRates({ id: "tier-only", name: "T", pricing: { tier: "low" } })).toBe("$");
    expect(compactPricingRates({ id: "none", name: "N" })).toBeNull();
  });
});

describe("modalities", () => {
  it("tells known from unknown", () => {
    expect(supportsImageInput(undefined)).toBe("unknown");
    expect(supportsImageInput(model())).toBe("unknown");
    expect(supportsImageInput(model({ input: ["text"] }))).toBe("no");
    expect(supportsImageInput(model({ input: ["text", "image"] }))).toBe("yes");
    expect(supportsImageOutput(model({ output: ["text"] }))).toBe("no");
    expect(supportsImageOutput(model({ output: ["text", "image"] }))).toBe("yes");
    expect(supportsImageOutput(model())).toBe("unknown");
  });
});

describe("contextSizeLabel", () => {
  it("shows a range when the agent lets the user choose, else the single size", () => {
    expect(
      contextSizeLabel(model({ contextWindows: [200_000, 1_000_000], contextWindow: 200_000 })),
    ).toBe("200K–1M");
    expect(contextSizeLabel(model({ contextWindow: 128_000 }))).toBe("128K");
    expect(contextSizeLabel(model({ contextWindows: [200_000], contextWindow: 200_000 }))).toBe(
      "200K",
    );
    expect(contextSizeLabel(model())).toBeNull();
    expect(contextSizeLabel(undefined)).toBeNull();
  });
});

describe("imagesBlocked", () => {
  it("blocks only when the agent itself said there is no image input", () => {
    expect(imagesBlocked(model({ input: ["text"] }))).toBe(true);
    expect(imagesBlocked({ ...model({ input: ["text"] }), estimatedFields: ["input"] })).toBe(
      false,
    );
    expect(imagesBlocked({ ...model({ input: ["text"] }), estimatedFields: ["context"] })).toBe(
      true,
    );
    expect(imagesBlocked(model({ input: ["text", "image"] }))).toBe(false);
    expect(imagesBlocked(model())).toBe(false);
    expect(imagesBlocked(undefined)).toBe(false);
  });
});

describe("thinking levels", () => {
  it("offers nothing when the model only has off, or when it is unknown", () => {
    expect(thinkingSupport(model({ thinkingLevels: [{ id: "off" }] }))).toBe("none");
    expect(thinkingSupport(model({ thinkingLevels: [{ id: "none" }] }))).toBe("none");
    expect(thinkingSupport(model({ reasoning: false }))).toBe("none");
    expect(thinkingSupport(model())).toBe("unknown");
    expect(thinkingSupport(undefined)).toBe("unknown");
    expect(selectableThinkingLevels(model({ thinkingLevels: [{ id: "off" }] }))).toEqual([]);
    expect(selectableThinkingLevels(model({ thinkingLevels: [{ id: "none" }] }))).toEqual([]);
    const some = model({ thinkingLevels: [{ id: "off" }, { id: "low" }] });
    expect(thinkingSupport(some)).toBe("levels");
    expect(selectableThinkingLevels(some).map((level) => level.id)).toEqual(["off", "low"]);
  });

  it("keeps a chosen level only while the model still offers it", () => {
    const some = model({ thinkingLevels: [{ id: "low" }, { id: "high" }] });
    expect(effectiveThinkingLevel(some, "high")).toBe("high");
    expect(effectiveThinkingLevel(some, "max")).toBeNull();
    expect(effectiveThinkingLevel(undefined, "high")).toBeNull();
    expect(effectiveThinkingLevel(some, null)).toBeNull();
  });

  it("translates known levels and falls back to the agent's name, then the id", () => {
    const t = (key: string) => `<${key}>`;
    expect(thinkingLevelLabel({ id: "high" }, t)).toBe("<thinking.level.high>");
    expect(thinkingLevelLabel({ id: "none", name: "None" }, t)).toBe("<thinking.level.off>");
    expect(thinkingLevelLabel({ id: "ultra", name: "Ultra" }, t)).toBe("Ultra");
    expect(thinkingLevelLabel({ id: "ultra" }, t)).toBe("ultra");
  });
});

describe("selectedModel", () => {
  const agent = (overrides: Partial<AgentInfo>): AgentInfo => ({
    id: "a",
    name: "A",
    kind: "acp",
    command: [],
    builtin: false,
    source: "command",
    listed: true,
    envNames: [],
    installed: true,
    enabled: true,
    status: "ready",
    auth: "unknown",
    version: null,
    checkedAt: null,
    capabilities: { approvals: true },
    models: [model({ contextWindow: 1 })],
    favoriteModels: [],
    ...overrides,
  });
  const list = (a: AgentInfo): AgentList => ({ agents: [a], defaultAgentId: a.id });

  it("uses the agent's reported default model when none is chosen", () => {
    const d: AgentModel = { id: "d", name: "D", capabilities: { contextWindow: 2 } };
    const agents = list(agent({ defaultModel: d }));
    expect(selectedModel(agents, { agentId: "a", modelId: null })).toBe(d);
    expect(selectedModel(agents, { agentId: "a", modelId: "m" })?.capabilities?.contextWindow).toBe(
      1,
    );
    expect(selectedModel(agents, { agentId: "a", modelId: "d" })).toBe(d);
    expect(selectedModel(agents, { agentId: "a", modelId: "x" })).toBeUndefined();
    expect(selectedModel(agents, { agentId: "zz", modelId: null })).toBeUndefined();
    expect(selectedModel(null, null)).toBeUndefined();
  });
});

describe("speeds", () => {
  const model: AgentModel = {
    id: "gpt",
    name: "GPT",
    capabilities: {
      speeds: [
        { id: "off", name: "Standard" },
        { id: "fast", name: "Fast" },
      ],
    },
  };

  it("keeps a speed only while the model still has it", () => {
    expect(effectiveSpeed(model, "fast")).toBe("fast");
    expect(effectiveSpeed(model, "ultrafast")).toBeNull();
    expect(effectiveSpeed(undefined, "fast")).toBeNull();
  });

  it("labels the trigger only for speeds faster than the standard one", () => {
    expect(fasterSpeedLabel(model, "fast")).toBe("Fast");
    expect(fasterSpeedLabel(model, "off")).toBeNull();
    expect(fasterSpeedLabel(model, null)).toBeNull();
  });
});

describe("modelGroupLabel", () => {
  const t = (key: string) => `translated:${key}`;
  it("translates known server group keys and passes everything else through", () => {
    expect(modelGroupLabel("grok:auto", t as never)).toBe("translated:model.groupGrokAuto");
    expect(modelGroupLabel("grok:official", t as never)).toBe("translated:model.groupGrokOfficial");
    expect(modelGroupLabel("grok:third-party", t as never)).toBe(
      "translated:model.groupGrokThirdParty",
    );
    // agent 自己报的分组名、已经翻译过的"其他"原样返回
    expect(modelGroupLabel("Anthropic", t as never)).toBe("Anthropic");
    expect(modelGroupLabel("其他", t as never)).toBe("其他");
  });
});
