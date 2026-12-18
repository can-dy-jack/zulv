import { createPricingResolver, priceTableOf } from "./pricing.ts";

/** 测试用的一小张价格表(真实价格在模型库里,这个包自己不带价格)。 */
export const testPricing = createPricingResolver(
  priceTableOf([
    { model: "gpt-5", input: 1.25, output: 10, cacheRead: 0.125 },
    { model: "gpt-5.5", input: 5, output: 30, cacheRead: 0.5 },
    { model: "gpt-6.1-sol", input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    { model: "claude-sonnet-4", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    { model: "claude-sonnet-5", input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
    { model: "claude-opus-4-1", input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
    { model: "claude-opus-4-8", input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    { model: "claude-haiku-4-5", input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  ]),
);
