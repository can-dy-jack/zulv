import { describe, expect, it } from "vite-plus/test";
import { fallbackPricesFromLitellm } from "./litellm.ts";

const entry = (over: Record<string, unknown>) => ({
  mode: "chat",
  input_cost_per_token: 3e-6,
  output_cost_per_token: 1.5e-5,
  ...over,
});

describe("fallbackPricesFromLitellm", () => {
  it("turns per-token costs into dollars per million tokens, with the cache prices", () => {
    expect(
      fallbackPricesFromLitellm({
        "claude-sonnet-4-5": entry({
          litellm_provider: "anthropic",
          cache_read_input_token_cost: 3e-7,
          cache_creation_input_token_cost: 3.75e-6,
        }),
      }),
    ).toEqual([
      { model: "claude-sonnet-4-5", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    ]);
  });

  it("only takes the maker's own provider, and strips the provider prefix from the name", () => {
    const prices = fallbackPricesFromLitellm({
      "deepseek/DeepSeek-Chat": entry({
        litellm_provider: "deepseek",
        input_cost_per_token: 2.8e-7,
        output_cost_per_token: 4.2e-7,
      }),
      "bedrock/anthropic.claude-x": entry({ litellm_provider: "bedrock" }),
      "together_ai/llama-9": entry({ litellm_provider: "together_ai" }),
    });
    expect(prices).toEqual([{ model: "deepseek-chat", input: 0.28, output: 0.42 }]);
  });

  it("prefers the provider listed first when a name appears twice, and skips non-chat and unpriced entries", () => {
    const prices = fallbackPricesFromLitellm({
      "gemini/shared-1": entry({ litellm_provider: "gemini", input_cost_per_token: 9e-6 }),
      "shared-1": entry({ litellm_provider: "openai" }),
      "img-1": entry({ litellm_provider: "openai", mode: "image_generation" }),
      "free-1": entry({ litellm_provider: "openai", input_cost_per_token: 0 }),
      "no-out": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 1e-6 },
    });
    expect(prices).toEqual([{ model: "shared-1", input: 3, output: 15 }]);
  });

  it("does not choke on other shapes", () => {
    expect(fallbackPricesFromLitellm(null)).toEqual([]);
    expect(fallbackPricesFromLitellm({ sample_spec: "docs", x: 3 })).toEqual([]);
  });
});
