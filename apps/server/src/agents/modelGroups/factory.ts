import type { AgentModel, ModelPricing } from "@zulv/contracts";
import { isFactoryTarget } from "@zulv/usage/server";
import { deriveMultiplierTier } from "../modelCosts.ts";
import type { ModelRule } from "./rule.ts";

// Factory(droid)的 ACP 模型清单是平铺的(只有 id、名称和"0.8x Factory token rate"),
// 它自己的界面(TUI 的 /model、桌面端)按内置注册表里的 `provider` 分组:
// Optimized Routing / Anthropic / OpenAI / Droid Core / Google / xAI / Custom Models。
// 注册表只在二进制里、不对外输出,所以这里按模型 id 的前缀推断(和注册表逐个核对过):
// 四家大厂的前缀之外的(glm、kimi、qwen、deepseek、minimax、nemotron、mistral…)都是 Droid Core。
const FACTORY_VENDORS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude-/i, "Anthropic"],
  [/^gpt-/i, "OpenAI"],
  [/^gemini-/i, "Google"],
  [/^grok-/i, "xAI"],
];

const FACTORY_TOKEN_RATE = /^(\d+(?:\.\d+)?)x\s+Factory token rate$/i;

export function factoryModelGroup(modelId: string, custom: boolean): string {
  if (custom) return "Custom Models";
  if (modelId === "auto" || modelId.startsWith("auto-")) return "Optimized Routing";
  return FACTORY_VENDORS.find(([pattern]) => pattern.test(modelId))?.[1] ?? "Droid Core";
}

/** 从 Factory ACP 模型的 `description`(如 `"0.8x Factory token rate"`)解析消耗倍率。 */
export function factoryModelPricing(
  model: Pick<AgentModel, "description">,
): ModelPricing | undefined {
  const description = model.description?.trim();
  if (description === undefined || description === "") return undefined;
  const match = FACTORY_TOKEN_RATE.exec(description);
  if (match === null) return undefined;
  const multiplier = Number(match[1]);
  if (!Number.isFinite(multiplier) || multiplier <= 0) return undefined;
  return {
    tier: deriveMultiplierTier(multiplier),
    multiplier,
    multiplierUnit: "Factory token",
  };
}

export const factoryRule: ModelRule = {
  matches: (agent) =>
    isFactoryTarget({
      agentId: agent.id,
      provider: agent.base ?? agent.id,
      command: agent.command,
    }),
  groupOf: (model, custom) => factoryModelGroup(model.id, custom),
  pricingOf: factoryModelPricing,
};
