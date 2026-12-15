import { providerModelGroup } from "./providerNames.ts";
import { isAgentNamed, type ModelRule } from "./rule.ts";

// omp 走 ACP,但模型清单和 pi 同一个形状:平铺,id 是 `<provider>/<模型 id>`,名字是模型本名
// (不带 provider),按 provider 连续排好。品牌名表和 pi 共用,只多一个 omp 自己的 provider。
const OMP_PROVIDER_NAMES: Readonly<Record<string, string>> = { devin: "Devin" };

export const ompModelGroup = (modelId: string): string | undefined =>
  providerModelGroup(modelId, OMP_PROVIDER_NAMES);

export const ompRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "omp"),
  groupOf: (model) => ompModelGroup(model.id),
};
