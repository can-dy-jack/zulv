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

export const devinRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "devin"),
  nameOf: (model) => devinModelName(model.name),
};
