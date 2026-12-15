import { isAgentNamed, type ModelRule } from "./rule.ts";

// Command Code 的 ACP 模型清单是平铺的,名字是干净的显示名,id 有两种形态:
// Claude、GPT 是裸 id(`claude-sonnet-5-5`、`gpt-6-sol`),其余是 `厂商/模型`(`deepseek/deepseek-v4-pro`)。
// 按模型厂商分组:裸 id 按前缀认,带前缀的查下面这张品牌名表(前缀转小写再查,表外的原样显示前缀)。
// 同一个厂商有多个前缀的合并成一个组(`z-ai` 和 `zai-org`、`minimax` 和 `MiniMaxAI`)。
const BARE_VENDORS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude-/i, "Anthropic"],
  [/^gpt-/i, "OpenAI"],
];

const VENDOR_NAMES: Readonly<Record<string, string>> = {
  deepseek: "DeepSeek",
  moonshotai: "Moonshot AI",
  "z-ai": "Z.AI",
  "zai-org": "Z.AI",
  minimax: "MiniMax",
  minimaxai: "MiniMax",
  qwen: "Qwen",
  xiaomi: "Xiaomi",
  meituan: "Meituan",
  stepfun: "StepFun",
  tencent: "Tencent",
  google: "Google",
  nvidia: "NVIDIA",
  meta: "Meta",
  xai: "xAI",
  mistral: "Mistral",
  amazon: "Amazon",
  sakana: "Sakana AI",
  thinkingmachines: "Thinking Machines",
  inclusionai: "inclusionAI",
};

export function commandCodeModelGroup(modelId: string): string | undefined {
  const slash = modelId.indexOf("/");
  if (slash <= 0) return BARE_VENDORS.find(([pattern]) => pattern.test(modelId))?.[1];
  const prefix = modelId.slice(0, slash);
  return VENDOR_NAMES[prefix.toLowerCase()] ?? prefix;
}

// 不认命令名 `cmd`:Windows 自带的命令行也叫 cmd,自定义 agent 很容易误中。
export const commandCodeRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "commandcode") || isAgentNamed(agent, "command-code"),
  groupOf: (model) => commandCodeModelGroup(model.id),
};
