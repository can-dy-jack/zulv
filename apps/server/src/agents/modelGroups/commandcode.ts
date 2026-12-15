import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

// 套餐限制:每个模型在 cmd 自己的模型目录里带 `minimumPlan`,套餐等级低于它就用不了
// (发消息时服务端返回 403 `MODEL_NOT_IN_PLAN`;账号有额外额度时例外,所以只在用户自己设了套餐时才标)。
// ACP 清单里没有这个信息,目录是 cmd 缓存在本地的公开模型表(不含凭据),读不到就不标。
// 套餐 id 和从低到高的顺序、显示名照 cmd 里的写法。
const PLAN_ORDER: ReadonlyArray<string> = [
  "individual-go",
  "individual-go-v1",
  "individual-goat",
  "individual-pro",
  "individual-pro-v1",
  "individual-provider",
  "individual-max",
  "individual-ultra",
  "teams-pro",
];

const PLAN_LABELS: Readonly<Record<string, string>> = {
  "individual-go": "Go",
  "individual-go-v1": "Go",
  "individual-goat": "GOAT",
  "individual-pro": "Pro",
  "individual-pro-v1": "Pro",
  "individual-provider": "Provider",
  "individual-max": "Max",
  "individual-ultra": "Ultra",
  "teams-pro": "Teams Pro",
};

/** 设置里能选的套餐(不含已经停用的 v1 写法)。 */
export const COMMAND_CODE_PLANS: ReadonlyArray<{ readonly id: string; readonly label: string }> =
  PLAN_ORDER.filter((id) => !id.endsWith("-v1")).map((id) => ({ id, label: PLAN_LABELS[id]! }));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** cmd 的模型目录缓存文件 → 模型 id 到最低套餐 id;不是预期的形状就是 null。 */
export function parseCatalogMinimums(text: string): ReadonlyMap<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const body = isRecord(parsed) ? parsed["body"] : undefined;
    const data = isRecord(body) ? body["data"] : undefined;
    if (!Array.isArray(data)) return null;
    const minimums = new Map<string, string>();
    for (const entry of data)
      if (
        isRecord(entry) &&
        typeof entry["id"] === "string" &&
        typeof entry["minimumPlan"] === "string"
      )
        minimums.set(entry["id"], entry["minimumPlan"]);
    return minimums;
  } catch {
    return null;
  }
}

/** 这个套餐下,这个模型至少要哪个套餐(显示名);能用或不知道就是 undefined。 */
export function commandCodeRequiresPlan(
  minimums: ReadonlyMap<string, string> | null,
  modelId: string,
  plan: string,
): string | undefined {
  const rank = PLAN_ORDER.indexOf(plan);
  const minimum = minimums?.get(modelId);
  const needed = minimum === undefined ? -1 : PLAN_ORDER.indexOf(minimum);
  return rank === -1 || needed === -1 || rank >= needed ? undefined : PLAN_LABELS[minimum!];
}

let catalogCache: {
  readonly file: string;
  readonly mtimeMs: number;
  readonly minimums: ReadonlyMap<string, string> | null;
} | null = null;

/** 读 cmd 本地缓存的模型目录(取最新的那份,按修改时间缓存);读不到是 null。 */
function localCatalogMinimums(): ReadonlyMap<string, string> | null {
  try {
    const dir = join(homedir(), ".commandcode", "cache", "model-catalog", "v1");
    const newest = readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => ({ file: join(dir, name), mtimeMs: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    if (newest === undefined) return null;
    if (catalogCache?.file === newest.file && catalogCache.mtimeMs === newest.mtimeMs)
      return catalogCache.minimums;
    const minimums = parseCatalogMinimums(readFileSync(newest.file, "utf8"));
    catalogCache = { ...newest, minimums };
    return minimums;
  } catch {
    return null;
  }
}

// 不认命令名 `cmd`:Windows 自带的命令行也叫 cmd,自定义 agent 很容易误中。
export const commandCodeRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "commandcode") || isAgentNamed(agent, "command-code"),
  groupOf: (model) => commandCodeModelGroup(model.id),
  plans: COMMAND_CODE_PLANS,
  requiresPlanOf: (model, plan) => commandCodeRequiresPlan(localCatalogMinimums(), model.id, plan),
};
