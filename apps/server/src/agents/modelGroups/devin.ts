import type { AgentModel } from "@zulv/contracts";
import { isAgentNamed, type ModelRule } from "./rule.ts";

// Devin 的模型名里有的带着默认思考强度(`SWE-2.1 Medium`、`SWE-2 High`、`GLM-5.2 High 1M`),
// 其实强度由会话里的 `thought_level` 单独选,改了强度名字还叫 Medium 会误导;显示时去掉这个词。
// Fusion 的名字是"主模型 + 副模型"的组合配置,强度是组合的一部分,不动。
const DEVIN_EFFORT_WORD = /\s+(?:low|medium|high|xhigh|max)\b/gi;

export function devinModelName(name: string): string | undefined {
  if (/^fusion\b/i.test(name)) return undefined;
  const stripped = name.replace(DEVIN_EFFORT_WORD, "").trim();
  return stripped === "" || stripped === name ? undefined : stripped;
}

// Devin 的清单是平铺的,没有厂商信息,185 个里 118 个是 Fusion(主模型 + 副模型的组合)。
// 普通模型的 id 是 `<厂商前缀>-<版本>-<默认强度>`,按前缀归到厂商;Fusion 是 Cognition 自己的产品,
// 和 SWE 一起归 Cognition(id 是 `fusion-<主模型>-sidekick-<副模型>`,名字是
// `Fusion (<主模型 强度> + <副模型 强度>)`),界面再把所有组合折成一项(见 `fusionOf`)。
// Fusion 的行名不动:选择器顶部的触发按钮只显示行名,去掉主模型会让人误以为选的是副模型。
const DEVIN_VENDORS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:swe-|adaptive$)/i, "Cognition"],
  [/^claude-/i, "Anthropic"],
  [/^gpt-/i, "OpenAI"],
  [/^gemini-/i, "Google"],
  [/^kimi-/i, "Moonshot AI"],
  [/^glm-/i, "Z.AI"],
  [/^grok-/i, "xAI"],
  [/^deepseek-/i, "DeepSeek"],
  [/^nemotron-/i, "NVIDIA"],
  [/^muse-/i, "Meta"],
  [/^ergo-/i, "Amazon"],
];

const FUSION_NAME = /^Fusion \((.+?) \+ (.+)\)$/;

/** Fusion 的主模型和副模型(显示名,带强度);不是 Fusion 或名字不是预期的形状就是 undefined。 */
export function devinFusionOf(
  model: AgentModel,
): { readonly main: string; readonly sidekick: string } | undefined {
  if (!model.id.startsWith("fusion-")) return undefined;
  const match = FUSION_NAME.exec(model.name);
  return match === null ? undefined : { main: match[1]!, sidekick: match[2]! };
}

export function devinModelGroup(model: AgentModel): string | undefined {
  if (model.id.startsWith("fusion-")) return "Cognition";
  return DEVIN_VENDORS.find(([pattern]) => pattern.test(model.id))?.[1];
}

export const devinRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "devin"),
  groupOf: devinModelGroup,
  nameOf: (model) => devinModelName(model.name),
  fusionOf: devinFusionOf,
};
