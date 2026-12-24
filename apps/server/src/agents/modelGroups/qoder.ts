import type { AgentModel, ModelCapabilities, ModelPricing } from "@zulv/contracts";
import { isQoderTarget } from "@zulv/usage/server";
import { deriveMultiplierTier } from "../modelCosts.ts";
import type { ModelRule } from "./rule.ts";

// Qoder CLI(1.1.86 实测 ACP)的模型清单是平铺的:id 是内部代号(auto、qmodel_latest、smodel…),
// 显示名给人类模型名,description 形如 "Reasoning · Vision · New · 0.40x Credit":
// - 有 "Reasoning" / "Vision" 标签的模型分别具备深度思考和图片输入;
// - 0.00x Credit 的模型免费(free);
// - 正数 x Credit 记成积分消耗倍率(multiplier,单位 Credit);
// - 分组按显示名里的厂商前缀,认不出的(包括 Auto、Ultimate、Sonus 等 Qoder 自家模型)归 Qoder。
const QODER_CREDIT_RATE = /(\d+(?:\.\d+)?)x\s+Credit\b/i;

const QODER_VENDORS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^qwen/i, "Qwen"],
  [/^kimi/i, "Moonshot AI"],
  [/^glm/i, "Z.AI"],
  [/^deepseek/i, "DeepSeek"],
  [/^minimax/i, "MiniMax"],
  [/^step/i, "StepFun"],
  [/^mimo/i, "Xiaomi"],
];

export function qoderModelGroup(model: Pick<AgentModel, "id" | "name">, custom: boolean): string {
  if (custom) return "Custom Models";
  if (model.id === "auto" || model.id.startsWith("auto-")) return "Optimized Routing";
  return QODER_VENDORS.find(([pattern]) => pattern.test(model.name.trim()))?.[1] ?? "Qoder";
}

/** 从 Qoder 模型的 `description`(如 `"Reasoning · Vision · 2.00x Credit"`)解析积分倍率;没有就是 undefined。 */
export function qoderCreditMultiplier(model: Pick<AgentModel, "description">): number | undefined {
  const description = model.description?.trim();
  if (description === undefined || description === "") return undefined;
  const match = QODER_CREDIT_RATE.exec(description);
  if (match === null) return undefined;
  const multiplier = Number(match[1]);
  return Number.isFinite(multiplier) && multiplier >= 0 ? multiplier : undefined;
}

export function qoderModelPricing(
  model: Pick<AgentModel, "description">,
): ModelPricing | undefined {
  const multiplier = qoderCreditMultiplier(model);
  if (multiplier === undefined || multiplier === 0) return undefined;
  return {
    tier: deriveMultiplierTier(multiplier),
    multiplier,
    multiplierUnit: "Credit",
  };
}

export function qoderModelFree(model: Pick<AgentModel, "description">): true | undefined {
  return qoderCreditMultiplier(model) === 0 ? true : undefined;
}

export function qoderModelCapabilities(
  model: Pick<AgentModel, "description">,
): ModelCapabilities | undefined {
  const description = model.description?.trim();
  if (description === undefined || description === "") return undefined;
  const tags = new Set(description.split(/[·•|]/).map((tag) => tag.trim().toLowerCase()));
  const reasoning = tags.has("reasoning");
  const vision = tags.has("vision");
  if (!reasoning && !vision) return undefined;
  return {
    ...(vision ? { input: ["text", "image"] } : {}),
    ...(reasoning ? { reasoning: true } : {}),
  };
}

export const qoderRule: ModelRule = {
  matches: (agent) =>
    isQoderTarget({
      agentId: agent.id,
      provider: agent.base ?? agent.id,
      command: agent.command,
    }),
  groupOf: (model, custom) => qoderModelGroup(model, custom),
  pricingOf: qoderModelPricing,
  freeOf: qoderModelFree,
  capabilitiesOf: qoderModelCapabilities,
};
