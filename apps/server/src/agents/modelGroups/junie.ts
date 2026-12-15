import type { AgentModel } from "@zulv/contracts";
import { isAgentNamed, type ModelRule } from "./rule.ts";

// Junie 的 ACP 模型清单自己带分组(JetBrains AI、自带 key 的 Anthropic / OpenAI / OpenRouter…),
// 分组直接用它上报的,这里不再推断;只有自带 key 的那几组,模型名带着组名前缀
// (`OpenRouter · Claude Sonnet 5`),和组标题重复,显示时去掉。
const SEPARATOR = " · ";

export function junieModelName(model: AgentModel): string | undefined {
  const prefix = model.group === undefined ? undefined : model.group + SEPARATOR;
  if (prefix === undefined || !model.name.startsWith(prefix)) return undefined;
  return model.name.slice(prefix.length).trim() || undefined;
}

export const junieRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "junie"),
  nameOf: junieModelName,
};
