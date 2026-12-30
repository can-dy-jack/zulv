import type { ModelEnrichment } from "../agentModels.ts";

/** 认 Provider 用的信息(AgentDef 的子集)。 */
export interface GroupSubject {
  readonly id: string;
  readonly kind?: string | undefined;
  readonly base?: string | undefined;
  readonly command: ReadonlyArray<string>;
}

/** 某个 Provider 的模型规则:怎么认它,以及怎么分组、怎么改显示名(都是可选的)。 */
export interface ModelRule {
  readonly matches: (agent: GroupSubject) => boolean;
  readonly groupOf?: ModelEnrichment["groupOf"];
  readonly nameOf?: ModelEnrichment["nameOf"];
  readonly fusionOf?: ModelEnrichment["fusionOf"];
  readonly pricingOf?: ModelEnrichment["pricingOf"];
  readonly freeOf?: ModelEnrichment["freeOf"];
  readonly capabilitiesOf?: ModelEnrichment["capabilitiesOf"];
  /** 这个 Provider 的思考强度档位怎么排(agent 报的不是从低到高时用);不返回 undefined,原样保留。 */
  readonly orderThinkingLevels?: ModelEnrichment["orderThinkingLevels"];
  readonly plans?: ModelEnrichment["plans"];
  readonly requiresPlanOf?: ModelEnrichment["requiresPlanOf"];
  /** 这个模型是否不含在订阅额度里、单独计费(如 grok 2.0 的第三方模型);不是就返回 undefined。 */
  readonly extraCostOf?: ModelEnrichment["extraCostOf"];
}

/** 预设 id(或 Registry 的 base)就是这个名字,或者启动命令的文件名是它(含 `.exe`)。 */
export function isAgentNamed({ id, base, command }: GroupSubject, name: string): boolean {
  if ((base ?? id) === name) return true;
  const binary = (command[0]?.split(/[\\/]/).pop() ?? "").toLowerCase();
  return binary === name || binary === `${name}.exe`;
}
