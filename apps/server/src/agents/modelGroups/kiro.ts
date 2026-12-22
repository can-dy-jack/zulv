import { isAgentNamed, type ModelRule } from "./rule.ts";

// Kiro 的 ACP 模型清单是平铺的(id、名称、描述),模型 id 带清晰的厂商前缀。
// 实测(kiro-cli 3.13.0)的模型:
//   auto, amazon-ergo,
//   claude-opus-5.5 / claude-sonnet-5.5 / claude-haiku-5.5 / claude-opus-5 / claude-sonnet-5 /
//   claude-opus-4.8 / claude-opus-4.7 / claude-opus-4.6 / claude-sonnet-4.6 /
//   claude-opus-4.5 / claude-sonnet-4.5 / claude-haiku-4.5,
//   gpt-5.6-sol / gpt-5.6-terra / gpt-5.6-luna,
//   grok-4.7, kimi-k3, deepseek-3.2, minimax-m2.5, minimax-m2.1, glm-5, qwen3-coder-next
// 按 id 前缀分组:"auto" 归 Optimized Routing,其余按厂商前缀归组,认不出的归 Other。
const KIRO_VENDORS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude-/i, "Anthropic"],
  [/^gpt-/i, "OpenAI"],
  [/^grok-/i, "xAI"],
  [/^kimi-/i, "Moonshot AI"],
  [/^deepseek-/i, "DeepSeek"],
  [/^minimax-/i, "MiniMax"],
  [/^glm-/i, "Z.AI"],
  [/^qwen/i, "Qwen"],
  [/^amazon-/i, "Amazon"],
  [/^gemini-/i, "Google"],
  [/^mistral-/i, "Mistral"],
];

export function kiroModelGroup(modelId: string, custom: boolean): string {
  if (custom) return "Custom Models";
  if (modelId === "auto" || modelId.startsWith("auto-")) return "Optimized Routing";
  return KIRO_VENDORS.find(([pattern]) => pattern.test(modelId))?.[1] ?? "Other";
}

export const kiroRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "kiro") || isAgentNamed(agent, "kiro-cli"),
  groupOf: (model, custom) => kiroModelGroup(model.id, custom),
};
