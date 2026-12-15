import type { AgentModel } from "@zulv/contracts";
import { isAgentNamed, type ModelRule } from "./rule.ts";

// Hermes 的 ACP 模型清单是平铺的:id 是 `<provider>:<模型>`(provider 取第一个冒号前面的,模型部分
// 可以再有斜杠和冒号,如 `openrouter:nvidia/nemotron-3-ultra-550b-a55b:free`),名字是
// `<provider 显示名> · <id 冒号后面的部分>`。名字总是以 ` · <模型部分>` 结尾,所以组名能从单个模型
// 的名字里精确切出来(显示名自己也可能带 " · ",如 `Nous · free tier`);行里只剩模型部分,免得和组标题重复。
// 手动添加的模型没有名字可切,用清单里同一个 provider 的组名,再没有就用 provider 标识。
const SEPARATOR = " · ";

const providerOf = (modelId: string): string | undefined => {
  const colon = modelId.indexOf(":");
  return colon > 0 ? modelId.slice(0, colon) : undefined;
};

const ownLabel = (model: AgentModel): string | undefined => {
  const colon = model.id.indexOf(":");
  if (colon <= 0) return undefined;
  const suffix = SEPARATOR + model.id.slice(colon + 1);
  if (!model.name.endsWith(suffix)) return undefined;
  return model.name.slice(0, model.name.length - suffix.length).trim() || undefined;
};

const labelCache = new WeakMap<object, Map<string, string>>();

/** provider → 显示名,取自清单里每个模型自己名字切出来的组名。 */
export function hermesProviderLabels(
  reported: ReadonlyArray<AgentModel>,
): ReadonlyMap<string, string> {
  const cached = labelCache.get(reported);
  if (cached !== undefined) return cached;
  const labels = new Map<string, string>();
  for (const model of reported) {
    const provider = providerOf(model.id);
    const label = ownLabel(model);
    if (provider !== undefined && label !== undefined && !labels.has(provider))
      labels.set(provider, label);
  }
  labelCache.set(reported, labels);
  return labels;
}

export function hermesModelGroup(
  model: AgentModel,
  reported: ReadonlyArray<AgentModel>,
): string | undefined {
  const provider = providerOf(model.id);
  if (provider === undefined) return undefined;
  return ownLabel(model) ?? hermesProviderLabels(reported).get(provider) ?? provider;
}

export function hermesModelName(model: AgentModel): string | undefined {
  const label = ownLabel(model);
  return label === undefined
    ? undefined
    : model.name.slice(label.length + SEPARATOR.length).trim() || undefined;
}

export const hermesRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "hermes"),
  groupOf: (model, _custom, reported) => hermesModelGroup(model, reported),
  nameOf: (model) => hermesModelName(model),
};
