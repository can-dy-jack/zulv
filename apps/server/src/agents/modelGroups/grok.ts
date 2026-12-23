import { isAgentNamed, type ModelRule } from "./rule.ts";

// grok 2.0(unified,2.0.25 实测 probe)的模型清单把第一方模型和 Cursor harness 带来的第三方模型
// 平铺在一起,_meta 里没有任何计费标记(所有模型的 agentType 都是 "grok-build-plan")。
// 只能按 id 前缀分:第一方是 xAI 自家的 `grok-*` 和 Cursor 自家的 `composer-*`(用户确认都含在订阅
// 额度里);其余都是第三方模型(单独计费、不含在订阅里,如 claude/gpt/gemini/kimi,以及描述里明说是
// Meta 的 muse-spark)。`default`(Auto 路由)拿不准会不会路由到第三方,按用户要求单独一组、不标记。
// 组名存的是 key 不是显示文案,界面按 key 翻译(见 web 的 modelGroupLabel)。
export const GROK_GROUP_AUTO = "grok:auto";
export const GROK_GROUP_OFFICIAL = "grok:official";
export const GROK_GROUP_THIRD_PARTY = "grok:third-party";

export function grokModelGroup(modelId: string, custom: boolean): string | undefined {
  if (custom) return undefined;
  if (modelId === "default") return GROK_GROUP_AUTO;
  return modelId.startsWith("grok-") || modelId.startsWith("composer-")
    ? GROK_GROUP_OFFICIAL
    : GROK_GROUP_THIRD_PARTY;
}

export const grokRule: ModelRule = {
  // 预设 id 是 grok,Registry 实例的 base 是 grok-build、命令本体还是 grok
  matches: (agent) => isAgentNamed(agent, "grok") || (agent.base ?? agent.id) === "grok-build",
  groupOf: (model, custom) => grokModelGroup(model.id, custom),
  extraCostOf: (model) =>
    grokModelGroup(model.id, false) === GROK_GROUP_THIRD_PARTY ? true : undefined,
};
