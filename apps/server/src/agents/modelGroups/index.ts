import type { ModelEnrichment } from "../agentModels.ts";
import { commandCodeRule } from "./commandcode.ts";
import { demoRule } from "./demo.ts";
import { devinRule } from "./devin.ts";
import { factoryRule } from "./factory.ts";
import { fxRule } from "./fx.ts";
import { grokRule } from "./grok.ts";
import { hermesRule } from "./hermes.ts";
import { junieRule } from "./junie.ts";
import { kiroRule } from "./kiro.ts";
import { ompRule } from "./omp.ts";
import { opencodeRule } from "./opencode.ts";
import { piRule } from "./pi.ts";
import { qoderRule } from "./qoder.ts";
import type { GroupSubject, ModelRule } from "./rule.ts";

export type { GroupSubject, ModelRule } from "./rule.ts";

/** 新增一个 Provider 的模型规则:在自己的文件里写一条 `ModelRule`,加进这里。 */
const RULES: ReadonlyArray<ModelRule> = [
  factoryRule,
  devinRule,
  opencodeRule,
  piRule,
  ompRule,
  fxRule,
  grokRule,
  commandCodeRule,
  junieRule,
  hermesRule,
  kiroRule,
  qoderRule,
  demoRule,
];

/** 这个 Provider 的显示名规则;没有规则就是 undefined(用 agent 报的名字)。 */
export function modelNamerOf(agent: GroupSubject): ModelEnrichment["nameOf"] {
  return RULES.find((rule) => rule.nameOf !== undefined && rule.matches(agent))?.nameOf;
}

/** 这个 Provider 的分组规则;没有规则就是 undefined(agent 自己没分组的模型保持平铺)。 */
export function modelGrouperOf(agent: GroupSubject): ModelEnrichment["groupOf"] {
  return RULES.find((rule) => rule.groupOf !== undefined && rule.matches(agent))?.groupOf;
}

/** 这个 Provider 按套餐限制模型的规则(可选套餐 + 某个套餐下哪些模型用不了);没有规则就是 undefined。 */
export function modelPlanRulesOf(agent: GroupSubject):
  | {
      readonly plans: NonNullable<ModelEnrichment["plans"]>;
      readonly requiresPlanOf: NonNullable<ModelEnrichment["requiresPlanOf"]>;
    }
  | undefined {
  const rule = RULES.find(
    (candidate) =>
      candidate.plans !== undefined &&
      candidate.requiresPlanOf !== undefined &&
      candidate.matches(agent),
  );
  return rule?.plans === undefined || rule.requiresPlanOf === undefined
    ? undefined
    : { plans: rule.plans, requiresPlanOf: rule.requiresPlanOf };
}

/** 这个 Provider 的"主模型 + 副模型"组合识别规则;没有规则就是 undefined(没有折叠成一项的模型)。 */
export function modelFusionOf(agent: GroupSubject): ModelEnrichment["fusionOf"] {
  return RULES.find((rule) => rule.fusionOf !== undefined && rule.matches(agent))?.fusionOf;
}

/** 这个 Provider 从模型元数据补全倍率/价格的规则;没有规则就是 undefined。 */
export function modelPricingOf(agent: GroupSubject): ModelEnrichment["pricingOf"] {
  return RULES.find((rule) => rule.pricingOf !== undefined && rule.matches(agent))?.pricingOf;
}

/** 这个 Provider 的"单独计费"标记规则;没有规则就是 undefined。 */
export function modelExtraCostOf(agent: GroupSubject): ModelEnrichment["extraCostOf"] {
  return RULES.find((rule) => rule.extraCostOf !== undefined && rule.matches(agent))?.extraCostOf;
}

/** 这个 Provider 的免费模型识别规则;没有规则就是 undefined。 */
export function modelFreeOf(agent: GroupSubject): ModelEnrichment["freeOf"] {
  return RULES.find((rule) => rule.freeOf !== undefined && rule.matches(agent))?.freeOf;
}

/** 这个 Provider 从模型元数据补全能力的规则;没有规则就是 undefined。 */
export function modelCapabilitiesOf(agent: GroupSubject): ModelEnrichment["capabilitiesOf"] {
  return RULES.find((rule) => rule.capabilitiesOf !== undefined && rule.matches(agent))
    ?.capabilitiesOf;
}

/** 这个 Provider 的思考强度排序规则;没有规则就是 undefined(按 agent 报的顺序)。 */
export function modelThinkingLevelsOrderOf(
  agent: GroupSubject,
): ModelEnrichment["orderThinkingLevels"] {
  return RULES.find((rule) => rule.orderThinkingLevels !== undefined && rule.matches(agent))
    ?.orderThinkingLevels;
}
