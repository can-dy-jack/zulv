import type { AgentModel } from "@zulv/contracts";
import { isFactoryTarget } from "@zulv/usage/server";
import type { ModelEnrichment } from "./agentModels.ts";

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

export function factoryModelGroup(modelId: string, custom: boolean): string {
  if (custom) return "Custom Models";
  if (modelId === "auto" || modelId.startsWith("auto-")) return "Optimized Routing";
  return FACTORY_VENDORS.find(([pattern]) => pattern.test(modelId))?.[1] ?? "Droid Core";
}

interface GroupSubject {
  readonly id: string;
  readonly base?: string | undefined;
  readonly command: ReadonlyArray<string>;
}

/** 这个 Provider 的分组规则;没有规则就是 undefined(agent 自己没分组的模型保持平铺)。 */
export function modelGrouperOf(agent: GroupSubject): ModelEnrichment["groupOf"] {
  const provider = agent.base ?? agent.id;
  if (!isFactoryTarget({ agentId: agent.id, provider, command: agent.command })) return undefined;
  return (model: AgentModel, custom: boolean) => factoryModelGroup(model.id, custom);
}
