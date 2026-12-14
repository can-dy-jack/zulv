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

// Devin 的模型名里有的带着默认思考强度(`SWE-2.1 Medium`、`SWE-2 High`、`GLM-5.2 High 1M`),
// 其实强度由会话里的 `thought_level` 单独选,改了强度名字还叫 Medium 会误导;显示时去掉这个词。
// Fusion 的名字是"主模型 + 副模型"的组合配置,强度是组合的一部分,不动。
const DEVIN_EFFORT_WORD = /\s+(?:low|medium|high|xhigh|max)\b/gi;

export function devinModelName(name: string): string | undefined {
  if (/^fusion\b/i.test(name)) return undefined;
  const stripped = name.replace(DEVIN_EFFORT_WORD, "").trim();
  return stripped === "" || stripped === name ? undefined : stripped;
}

const isDevinTarget = ({ id, base, command }: GroupSubject): boolean =>
  (base ?? id) === "devin" || /^devin(?:\.exe)?$/i.test(command[0]?.split(/[\\/]/).pop() ?? "");

/** 这个 Provider 的显示名规则;没有规则就是 undefined(用 agent 报的名字)。 */
export function modelNamerOf(agent: GroupSubject): ModelEnrichment["nameOf"] {
  if (!isDevinTarget(agent)) return undefined;
  return (model: AgentModel) => devinModelName(model.name);
}

/** 这个 Provider 的分组规则;没有规则就是 undefined(agent 自己没分组的模型保持平铺)。 */
export function modelGrouperOf(agent: GroupSubject): ModelEnrichment["groupOf"] {
  const provider = agent.base ?? agent.id;
  if (!isFactoryTarget({ agentId: agent.id, provider, command: agent.command })) return undefined;
  return (model: AgentModel, custom: boolean) => factoryModelGroup(model.id, custom);
}
