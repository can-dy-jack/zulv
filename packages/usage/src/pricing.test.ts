import { describe, expect, it } from "vite-plus/test";
import {
  costOfUsage,
  createPricingResolver,
  noPricing,
  normalizeModelId,
  priceTableOf,
} from "./pricing.ts";
import { testPricing } from "./testPricing.ts";

describe("normalizeModelId", () => {
  it("drops the trailing thinking level and the bracket suffix", () => {
    expect(normalizeModelId("GPT-6.1-sol/xhigh")).toBe("gpt-6.1-sol");
    expect(normalizeModelId("gpt-6.1-sol/xhigh[1m]")).toBe("gpt-6.1-sol");
    expect(normalizeModelId("deepseek/deepseek-v4.1-flash")).toBe("deepseek/deepseek-v4.1-flash");
  });
});

describe("createPricingResolver", () => {
  it("resolves the real name, the 1M suffix, an effort suffix, a vendor prefix and a dated id", () => {
    expect(testPricing("claude-sonnet-5[1m]")?.inputPerMillionUsd).toBe(2);
    expect(testPricing("gpt-6.1-sol/ultra")?.inputPerMillionUsd).toBe(2);
    expect(testPricing("openai/gpt-6.1-sol")?.inputPerMillionUsd).toBe(2);
    expect(testPricing("claude-haiku-4-5-20251001")?.inputPerMillionUsd).toBe(1);
    expect(testPricing("claude-opus-4-1-20250805")?.inputPerMillionUsd).toBe(15);
    expect(testPricing("claude-sonnet-4-20250514")?.inputPerMillionUsd).toBe(3);
  });

  it("never guesses: aliases, unknown models and a longer name are unpriced", () => {
    expect(testPricing("opus")).toBeNull();
    expect(testPricing("sonnet[1m]")).toBeNull();
    expect(testPricing("claude-opus-9")).toBeNull();
    expect(testPricing("codex-auto-review")).toBeNull();
    // 不能借用 gpt-5.5 的价
    expect(testPricing("gpt-5.5-turbo")).toBeNull();
    expect(testPricing("   ")).toBeNull();
  });

  it("builds a price from the columns it has; a missing cache price falls back to the input price", () => {
    const resolve = createPricingResolver(
      priceTableOf([{ model: "acme-1", input: 1, output: 2, cacheRead: null, cacheWrite: 3 }]),
    );
    expect(resolve("ACME-1[1m]")).toEqual({
      inputPerMillionUsd: 1,
      outputPerMillionUsd: 2,
      cacheWritePerMillionUsd: 3,
    });
    const tokens = { input: 0, cacheRead: 1_000_000, cacheWrite: 0, output: 0, reasoning: 0 };
    expect(costOfUsage(tokens, "acme-1", null, resolve)).toEqual({ kind: "estimated", usd: 1 });
  });

  it("prices every part of a turn", () => {
    const cost = costOfUsage(
      {
        input: 1_000_000,
        cacheRead: 1_000_000,
        cacheWrite: 1_000_000,
        output: 1_000_000,
        reasoning: 0,
      },
      "gpt-6.1-sol",
      null,
      testPricing,
    );
    expect(cost).toEqual({ kind: "estimated", usd: 2 + 0.1 + 2.5 + 10 });
  });

  it("is unpriced without a price source", () => {
    const tokens = { input: 1, cacheRead: 0, cacheWrite: 0, output: 1, reasoning: 0 };
    expect(costOfUsage(tokens, "gpt-5", null)).toEqual({ kind: "unpriced" });
    expect(noPricing()).toBeNull();
  });
});
