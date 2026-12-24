import { describe, expect, it } from "vite-plus/test";
import {
  acpContextSize,
  acpModelCatalog,
  agentVersionOf,
  parseCacheUsage,
  parseCachedInputUsage,
  parseGrokUsage,
  parseTokenCount,
  parseModelUsage,
  parseTurnUsage,
  antigravityTierOf,
} from "./acpAdapter.ts";

describe("agentVersionOf", () => {
  it("prefers agentInfo.version and falls back to _meta.agentVersion (grok 2.0)", () => {
    expect(agentVersionOf({ agentInfo: { version: " 1.0.105 " } })).toBe("1.0.105");
    expect(agentVersionOf({ _meta: { agentVersion: "2.0.25" } })).toBe("2.0.25");
    expect(
      agentVersionOf({ agentInfo: { version: "1.0.105" }, _meta: { agentVersion: "2.0.25" } }),
    ).toBe("1.0.105");
  });

  it("returns null when neither reports a non-empty string", () => {
    expect(agentVersionOf(null)).toBeNull();
    expect(agentVersionOf({})).toBeNull();
    expect(agentVersionOf({ agentInfo: null, _meta: { agentVersion: 42 } })).toBeNull();
    expect(agentVersionOf({ agentInfo: { version: "" }, _meta: { agentVersion: " " } })).toBeNull();
  });
});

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

  it("reads each model's own context size from the _meta extension (grok)", () => {
    // 实测 grok 的 session/new:model 选项和旧 models 状态同时存在,_meta 只在后者上
    const catalog = acpModelCatalog({
      configOptions: [model],
      models: {
        currentModelId: "a",
        availableModels: [
          { modelId: "a", _meta: { totalContextTokens: 128_000 } },
          { modelId: "b", _meta: { totalContextTokens: 256_000 } },
        ],
      },
    });
    expect(catalog.models.find((entry) => entry.id === "a")?.capabilities).toEqual({
      contextWindow: 128_000,
    });
    expect(catalog.models.find((entry) => entry.id === "b")?.capabilities).toEqual({
      contextWindow: 256_000,
    });
  });

  it("attaches the _meta context size on the legacy models path too", () => {
    expect(
      acpModelCatalog({
        models: {
          currentModelId: "x",
          availableModels: [{ modelId: "x", name: "X", _meta: { totalContextTokens: 256_000 } }],
        },
      }).models,
    ).toEqual([{ id: "x", name: "X", capabilities: { contextWindow: 256_000 } }]);
  });

  it("keeps option-derived capabilities ahead of the _meta size on the current model", () => {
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
      ],
      models: {
        currentModelId: "a",
        availableModels: [{ modelId: "a", _meta: { totalContextTokens: 128_000 } }],
      },
    });
    expect(catalog.models.find((entry) => entry.id === "a")?.capabilities).toEqual({
      contextWindows: [200_000, 1_000_000],
      contextWindow: 1_000_000,
    });
    expect(catalog.models.find((entry) => entry.id === "b")?.capabilities).toBeUndefined();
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
  it("maps Antigravity's accumulated turn usage the same way (thought is part of the output)", () => {
    // 实测 Antigravity 1.6.1(5 次请求的回合):110967 = 30936 + 1208 + 78823
    expect(
      parseTurnUsage({
        inputTokens: 30_936,
        outputTokens: 1_208,
        cachedReadTokens: 78_823,
        cachedWriteTokens: 0,
        thoughtTokens: 663,
        totalTokens: 110_967,
      }),
    ).toEqual({ input: 30_936, cacheRead: 78_823, cacheWrite: 0, output: 1_208, reasoning: 663 });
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
  it("adds opencode's thought tokens to the output, since its total is the sum of all of them", () => {
    // 实测 opencode:8115 = 282 + 14 + 139 + 7680
    expect(
      parseTurnUsage(
        {
          inputTokens: 282,
          outputTokens: 14,
          totalTokens: 8115,
          thoughtTokens: 139,
          cachedReadTokens: 7680,
        },
        true,
      ),
    ).toEqual({ input: 282, cacheRead: 7680, cacheWrite: 0, output: 153, reasoning: 139 });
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

describe("parseCachedInputUsage", () => {
  it("subtracts the cache read from vibe-acp's cache-inclusive input", () => {
    // vibe-acp 3.2.3 源码口径:`inputTokens` 含缓存读,`cachedReadTokens` 是子集、0 时省略
    expect(
      parseCachedInputUsage({
        inputTokens: 12_000,
        outputTokens: 800,
        totalTokens: 12_800,
        cachedReadTokens: 10_000,
      }),
    ).toEqual({ input: 2_000, cacheRead: 10_000, cacheWrite: 0, output: 800, reasoning: 0 });
  });
  it("treats an omitted cachedReadTokens as zero (vibe-acp omits it when 0)", () => {
    expect(parseCachedInputUsage({ inputTokens: 100, outputTokens: 50, totalTokens: 150 })).toEqual(
      { input: 100, cacheRead: 0, cacheWrite: 0, output: 50, reasoning: 0 },
    );
  });
  it("keeps fx's thought tokens, which are a subset of its output", () => {
    // fx 0.0.21 实测:一回合两次模型请求的合计,输入 15910 里 15759 是缓存读、思考 99 算在输出 174 里
    expect(
      parseCachedInputUsage({
        totalTokens: 16_084,
        inputTokens: 15_910,
        outputTokens: 174,
        cachedReadTokens: 15_759,
        thoughtTokens: 99,
      }),
    ).toEqual({ input: 151, cacheRead: 15_759, cacheWrite: 0, output: 174, reasoning: 99 });
  });
  it("clips thought tokens that exceed the output", () => {
    expect(
      parseCachedInputUsage({ inputTokens: 10, outputTokens: 5, thoughtTokens: 9 })?.reasoning,
    ).toBe(5);
  });
  it("is undefined unless input and output are really reported", () => {
    expect(parseCachedInputUsage(undefined)).toBeUndefined();
    expect(parseCachedInputUsage(null)).toBeUndefined();
    expect(parseCachedInputUsage({ inputTokens: 10 })).toBeUndefined();
    expect(parseCachedInputUsage({ outputTokens: 10 })).toBeUndefined();
    expect(parseCachedInputUsage({ inputTokens: -1, outputTokens: 1 })).toBeUndefined();
    expect(
      parseCachedInputUsage({ inputTokens: 1, outputTokens: 1, cachedReadTokens: "x" }),
    ).toBeUndefined();
  });
});

describe("parseGrokUsage", () => {
  const entry = {
    inputTokens: 22_144,
    outputTokens: 36,
    cachedReadTokens: 2176,
    cacheCreationTokens: 0,
    reasoningTokens: 35,
  };

  it("takes the whole turn from _meta.usage, minus the cache from the input, under the session's model", () => {
    // 实测 grok:totalTokens 22180 = inputTokens + outputTokens,所以输入含缓存读
    expect(
      parseGrokUsage({
        modelId: "grok-4.7",
        inputTokens: 1,
        usage: { ...entry, modelUsage: { "grok-4.7-build": entry } },
      }),
    ).toEqual({
      byModel: false,
      parts: [
        {
          model: "grok-4.7",
          tokens: { input: 19_968, cacheRead: 2176, cacheWrite: 0, output: 36, reasoning: 35 },
        },
      ],
    });
  });

  it("splits by model only when more than one model was used, normalizing the -build key", () => {
    const small = { inputTokens: 100, outputTokens: 10, cachedReadTokens: 40, reasoningTokens: 50 };
    expect(
      parseGrokUsage(
        {
          modelId: "grok-4.7",
          usage: { ...entry, modelUsage: { "grok-4.7-build": entry, "grok-mini": small } },
        },
        new Set(["grok-4.7", "grok-mini"]),
      ),
    ).toEqual({
      byModel: true,
      parts: [
        {
          model: "grok-4.7",
          tokens: { input: 19_968, cacheRead: 2176, cacheWrite: 0, output: 36, reasoning: 35 },
        },
        {
          model: "grok-mini",
          // 思考不会超过输出
          tokens: { input: 60, cacheRead: 40, cacheWrite: 0, output: 10, reasoning: 10 },
        },
      ],
    });
  });

  it("normalizes the -build suffix only against the session's own model list", () => {
    const usage = { ...entry, modelUsage: { "grok-4.7-build": entry, "grok-mini": entry } };
    const names = (known?: ReadonlySet<string>) =>
      parseGrokUsage({ usage }, known)?.parts.map((part) => part.model);
    // 精确命中优先:清单里真有叫 …-build 的模型就不改名
    expect(names(new Set(["grok-4.7-build", "grok-mini"]))).toEqual([
      "grok-4.7-build",
      "grok-mini",
    ]);
    // 剥掉后缀对不上清单的保留原文
    expect(names(new Set(["grok-4.7"]))).toEqual(["grok-4.7", "grok-mini"]);
    // 没有清单不改名
    expect(names()).toEqual(["grok-4.7-build", "grok-mini"]);
  });

  it("is undefined without a complete usage, and never reads the last-request fields at the top", () => {
    expect(parseGrokUsage(undefined)).toBeUndefined();
    expect(parseGrokUsage({ inputTokens: 5, outputTokens: 5 })).toBeUndefined();
    expect(parseGrokUsage({ usage: { inputTokens: 5 } })).toBeUndefined();
    expect(
      parseGrokUsage({ usage: { inputTokens: 5, outputTokens: 1, reasoningTokens: "x" } }),
    ).toBeUndefined();
  });
});

describe("parseModelUsage", () => {
  const claude = {
    quota: {
      token_count: { totalTokens: 5500 },
      model_usage: [
        {
          model: "claude-sonnet-5[1m]",
          token_count: {
            totalTokens: 5500,
            inputTokens: 1000,
            cachedInputTokens: 4000,
            cachedWriteTokens: 200,
            outputTokens: 300,
            reasoningOutputTokens: 0,
          },
        },
        { model: "claude-haiku-4-5", token_count: { inputTokens: 7, outputTokens: 3 } },
        { model: "claude-opus-5", token_count: { inputTokens: 0, outputTokens: 0 } },
      ],
    },
  };

  it("splits claude-agent-acp's per-model rows onto non-overlapping counts and drops empty ones", () => {
    expect(parseModelUsage(claude)).toEqual([
      {
        model: "claude-sonnet-5[1m]",
        tokens: { input: 1000, cacheRead: 4000, cacheWrite: 200, output: 300, reasoning: 0 },
      },
      {
        model: "claude-haiku-4-5",
        tokens: { input: 7, cacheRead: 0, cacheWrite: 0, output: 3, reasoning: 0 },
      },
    ]);
  });
  it("reads the codex-acp field name for cache writes (deepseek-acp 0.14.0 sends the same shape)", () => {
    // deepseek-acp 0.14.0 的 token_count 照 codex-acp:缓存写叫 cacheWriteInputTokens 而不是 cachedWriteTokens
    expect(
      parseModelUsage({
        quota: {
          token_count: null,
          model_usage: [
            {
              model: "deepseek-v4-pro",
              token_count: {
                totalTokens: 6300,
                inputTokens: 1000,
                cachedInputTokens: 4000,
                cacheWriteInputTokens: 200,
                outputTokens: 300,
                reasoningOutputTokens: 120,
              },
            },
          ],
        },
      }),
    ).toEqual([
      {
        model: "deepseek-v4-pro",
        tokens: { input: 1000, cacheRead: 4000, cacheWrite: 200, output: 300, reasoning: 120 },
      },
    ]);
  });
  it("reads Qoder CLI's snake_case token_count (1.1.86 实测形状) and drops its all-zero rows", () => {
    // Qoder 1.1.86 的 session/prompt 响应:_meta.quota.model_usage 的 token_count 是 snake_case;
    // 实测后端目前把 input/output 都报成 0(还带一条 auto 路由),这类全 0 的项照常丢掉
    expect(
      parseModelUsage({
        quota: {
          token_count: {
            input_tokens: 1200,
            output_tokens: 300,
            cache_read_input_tokens: 4000,
            cache_creation_input_tokens: 200,
          },
          model_usage: [
            {
              model: "qmodel_latest",
              token_count: {
                input_tokens: 1200,
                output_tokens: 300,
                cache_read_input_tokens: 4000,
                cache_creation_input_tokens: 200,
              },
            },
            { model: "auto", token_count: { input_tokens: 0, output_tokens: 0 } },
          ],
        },
      }),
    ).toEqual([
      {
        model: "qmodel_latest",
        tokens: { input: 1200, cacheRead: 4000, cacheWrite: 200, output: 300, reasoning: 0 },
      },
    ]);
    expect(
      parseModelUsage({
        quota: {
          model_usage: [
            { model: "qmodel_latest", token_count: { input_tokens: 0, output_tokens: 0 } },
          ],
        },
      }),
    ).toEqual([]);
  });
  it("reads a real claude-agent-acp turn, where the model's row exceeds the main loop's usage", () => {
    // 实测(第二个回合):`usage` 只有主循环(17398),`model_usage` 还含下一步建议等内部请求(18432)
    expect(
      parseModelUsage({
        quota: {
          token_count: { totalTokens: 17_398, inputTokens: 39 },
          model_usage: [
            {
              model: "deepseek-v4.1-flash[1m]",
              token_count: {
                totalTokens: 18_432,
                inputTokens: 200,
                cachedInputTokens: 17_920,
                cachedWriteTokens: 0,
                outputTokens: 312,
                reasoningOutputTokens: 0,
              },
            },
          ],
        },
      }),
    ).toEqual([
      {
        model: "deepseek-v4.1-flash[1m]",
        tokens: { input: 200, cacheRead: 17_920, cacheWrite: 0, output: 312, reasoning: 0 },
      },
    ]);
  });
  it("is undefined when there is nothing usable, and one broken row voids the lot", () => {
    expect(parseModelUsage(undefined)).toBeUndefined();
    expect(parseModelUsage({ quota: {} })).toBeUndefined();
    expect(
      parseModelUsage({ quota: { model_usage: [{ model: "x", token_count: {} }] } }),
    ).toBeUndefined();
    expect(
      parseModelUsage({
        quota: { model_usage: [{ model: "", token_count: { inputTokens: 1, outputTokens: 1 } }] },
      }),
    ).toBeUndefined();
    expect(
      parseModelUsage({
        quota: {
          model_usage: [
            { model: "a", token_count: { inputTokens: 1, outputTokens: 1 } },
            { model: "b", token_count: { inputTokens: -1, outputTokens: 1 } },
          ],
        },
      }),
    ).toBeUndefined();
    expect(parseModelUsage({ quota: { model_usage: [] } })).toEqual([]);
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

describe("antigravityTierOf", () => {
  it("reads the plan name Antigravity reports when a session is created", () => {
    // 实测 Antigravity 1.6.1 的 session/new 响应
    expect(
      antigravityTierOf({
        antigravity: {
          tier: {
            name: "Google AI Pro",
            id: "g1-pro-tier",
            upgradeUri: "https://antigravity.google/g1-upgrade",
          },
        },
      }),
    ).toBe("Google AI Pro");
    expect(antigravityTierOf({ antigravity: { tier: { name: " " } } })).toBeUndefined();
    expect(antigravityTierOf({ antigravity: {} })).toBeUndefined();
    expect(antigravityTierOf(undefined)).toBeUndefined();
  });
});

describe("grok 2.0 model _meta (2.0.25 实测 probe 的真实形状)", () => {
  const fastOption = {
    id: "fast",
    name: "Speed",
    category: null,
    type: "select",
    currentValue: "false",
    options: [
      { value: "false", name: "Standard" },
      { value: "true", name: "Fast" },
    ],
  };
  const grok47Meta = {
    agentType: "grok-build-plan",
    totalContextTokens: 256_000,
    contextWindows: [256_000, 500_000],
    supportsReasoningEffort: true,
    reasoningEffort: "high",
    modelOptions: [
      {
        id: "fast",
        name: "Speed",
        kind: "boolean",
        values: [
          { value: "false", name: "Standard" },
          { value: "true", name: "Fast" },
        ],
        currentValue: "false",
      },
    ],
  };

  it("reads context window choices, the selected window and fast speeds per model", () => {
    // 真实 grok 的 model 配置项:选项值就是模型 id
    const grokModelOption = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "grok-4.7",
      options: [
        { value: "grok-4.7", name: "Grok 4.7" },
        { value: "grok-4.6", name: "Grok 4.6" },
        { value: "claude-opus-5-6", name: "Claude Opus 5.6" },
      ],
    };
    const catalog = acpModelCatalog({
      configOptions: [grokModelOption],
      models: {
        currentModelId: "grok-4.7",
        availableModels: [
          {
            modelId: "grok-4.7",
            name: "Grok 4.7",
            _meta: { ...grok47Meta, contextWindow: 500_000 },
          },
          { modelId: "grok-4.6", name: "Grok 4.6", _meta: { totalContextTokens: 256_000 } },
          {
            modelId: "claude-opus-5-6",
            name: "Claude Opus 5.6",
            _meta: { totalContextTokens: 300_000, contextWindows: [300_000, 1_000_000] },
          },
        ],
      },
    });
    // 选过 500K:当前档是 500000,档位列表照报
    expect(catalog.models.find((entry) => entry.id === "grok-4.7")?.capabilities).toEqual({
      contextWindows: [256_000, 500_000],
      contextWindow: 500_000,
      speeds: [
        { id: "false", name: "Standard" },
        { id: "true", name: "Fast" },
      ],
    });
    // 没选过窗口:退回默认值,没有档位列表就不报 contextWindows
    expect(catalog.models.find((entry) => entry.id === "grok-4.6")?.capabilities).toEqual({
      contextWindow: 256_000,
    });
    expect(catalog.models.find((entry) => entry.id === "claude-opus-5-6")?.capabilities).toEqual({
      contextWindows: [300_000, 1_000_000],
      contextWindow: 300_000,
    });
  });

  it("recognizes the fast config option only when the current model declares it in _meta", () => {
    const withMeta = acpModelCatalog({
      configOptions: [model, fastOption],
      models: {
        currentModelId: "a",
        availableModels: [{ modelId: "a", _meta: grok47Meta }],
      },
    });
    expect(withMeta.models.find((entry) => entry.id === "a")?.capabilities?.speeds).toEqual([
      { id: "false", name: "Standard" },
      { id: "true", name: "Fast" },
    ]);
    // 同样的 fast 配置项,模型没有 _meta.modelOptions(别的 agent):不认
    const withoutMeta = acpModelCatalog({ configOptions: [model, fastOption] });
    expect(withoutMeta.models.every((entry) => entry.capabilities === undefined)).toBe(true);
  });

  it("prefers the selected contextWindow over totalContextTokens in acpContextSize", () => {
    const setup = {
      models: {
        currentModelId: "grok-4.7",
        availableModels: [
          { modelId: "grok-4.7", _meta: { ...grok47Meta, contextWindow: 500_000 } },
          { modelId: "grok-4.6", _meta: { totalContextTokens: 256_000 } },
        ],
      },
    };
    expect(acpContextSize(setup)).toBe(500_000);
    expect(
      acpContextSize({
        models: {
          currentModelId: "grok-4.7",
          availableModels: [{ modelId: "grok-4.7", _meta: grok47Meta }],
        },
      }),
    ).toBe(256_000);
    expect(acpContextSize({ models: { currentModelId: "x", availableModels: [] } })).toBeNull();
  });
});
