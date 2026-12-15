import { splitPiModelId } from "@zulv/provider-pi/server/piAdapter";
import type { ModelRule } from "./rule.ts";

// pi 的模型 id 是 `<provider>/<模型 id>`(见 piAdapter 的 `piModelId`),provider 是 pi 自己的标识
// (`/login`、`--provider` 用的那个),RPC 不给显示名。常见的配一张品牌名,表外的(含用户在
// models.json 里自定义的)原样显示 provider 标识。
const PI_PROVIDER_NAMES: Readonly<Record<string, string>> = {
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

export function piModelGroup(modelId: string): string | undefined {
  const provider = splitPiModelId(modelId)?.provider;
  return provider === undefined ? undefined : (PI_PROVIDER_NAMES[provider] ?? provider);
}

export const piRule: ModelRule = {
  matches: (agent) => agent.kind === "pi",
  groupOf: (model) => piModelGroup(model.id),
};
