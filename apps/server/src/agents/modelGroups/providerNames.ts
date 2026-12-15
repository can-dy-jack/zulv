import { splitPiModelId } from "@zulv/provider-pi/server/piAdapter";

// pi 和 omp(pi 的衍生版)的模型 id 都是 `<provider>/<模型 id>`(见 piAdapter 的 `piModelId`),
// provider 是它们自己的标识(`/login`、`--provider` 用的那个),RPC 不给显示名。
// 常见的配一张品牌名,表外的(含用户在 models 配置里自定义的)原样显示 provider 标识。
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  "google-vertex": "Google Vertex AI",
  "github-copilot": "GitHub Copilot",
  openrouter: "OpenRouter",
  mistral: "Mistral",
  groq: "Groq",
  cerebras: "Cerebras",
  xai: "xAI",
  deepseek: "DeepSeek",
  "amazon-bedrock": "Amazon Bedrock",
  "kimi-coding": "Kimi For Coding",
  minimax: "MiniMax",
  huggingface: "Hugging Face",
  fireworks: "Fireworks",
  opencode: "OpenCode Zen",
  "opencode-go": "OpenCode Go",
};

/** 按 `<provider>/<模型 id>` 分组:有品牌名用品牌名(`extra` 是这个 agent 独有的),没有就用 provider 标识;id 里没有 provider 就不分组。 */
export function providerModelGroup(
  modelId: string,
  extra: Readonly<Record<string, string>> = {},
): string | undefined {
  const provider = splitPiModelId(modelId)?.provider;
  return provider === undefined
    ? undefined
    : (extra[provider] ?? PROVIDER_NAMES[provider] ?? provider);
}
