import type { AgentModel } from "@zulv/contracts";
import { splitPiModelId } from "@zulv/provider-pi/server/piAdapter";
import { providerModelGroup } from "./providerNames.ts";
import { isAgentNamed, type ModelRule } from "./rule.ts";

// fx 的 ACP 模型清单是平铺的,只列当前 provider(`fx provider`)的模型,id 的形状跟着 provider 走:
// AI Gateway 是 `厂商/模型`(`google/gemini-4-neon`),自定义连接是端点认的 id(OpenRouter 的
// `openai/gpt-4.1-mini`,自己的路由是 `上游名/模型`),Google、Codex、Grok 是不带斜杠的裸 id。
// 所以只有带斜杠的才按前缀分组,裸 id 的(单一厂商的目录)保持平铺;名字在自定义连接里就是 id,
// 以 `<前缀>/` 开头才去掉(正经的显示名不动),免得和组标题重复。
const FX_PROVIDER_NAMES: Readonly<Record<string, string>> = { zai: "Z.AI" };

export const fxModelGroup = (modelId: string): string | undefined =>
  providerModelGroup(modelId, FX_PROVIDER_NAMES);

export function fxModelName(model: AgentModel): string | undefined {
  const provider = splitPiModelId(model.id)?.provider;
  if (provider === undefined || !model.name.startsWith(`${provider}/`)) return undefined;
  return model.name.slice(provider.length + 1).trim() || undefined;
}

export const fxRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "fx"),
  groupOf: (model) => fxModelGroup(model.id),
  nameOf: fxModelName,
};
