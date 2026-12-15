import type { AgentModel } from "@zulv/contracts";
import { isAgentNamed, type ModelRule } from "./rule.ts";

// opencode 的 ACP 模型清单是平铺的,但每项的 id 是 `<providerID>/<modelID>`(providerID 不含斜杠,
// modelID 可以再有斜杠),名字是 `<provider 显示名> / <模型名>`。按 providerID 分组最稳(id 不会变),
// 组名用 opencode 给的显示名(同一 provider 下所有名字去掉最后一段后的最长公共前缀;显示名自己
// 也可能带 " / ",所以不能按第一个分隔符拆);行里的名字去掉这段前缀,免得和组标题重复。
const OPENCODE_SEPARATOR = " / ";

const opencodeProviderId = (modelId: string): string | undefined => {
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash) : undefined;
};

const providerNameCache = new WeakMap<object, Map<string, string>>();

/** providerID → 显示名;从名字里推不出来的 provider 不在表里。 */
export function opencodeProviderNames(
  reported: ReadonlyArray<AgentModel>,
): ReadonlyMap<string, string> {
  const cached = providerNameCache.get(reported);
  if (cached !== undefined) return cached;
  const prefixes = new Map<string, string[][]>();
  for (const model of reported) {
    const provider = opencodeProviderId(model.id);
    if (provider === undefined) continue;
    const list = prefixes.get(provider) ?? [];
    list.push(model.name.split(OPENCODE_SEPARATOR).slice(0, -1));
    prefixes.set(provider, list);
  }
  const names = new Map<string, string>();
  for (const [provider, lists] of prefixes) {
    const [first = [], ...rest] = lists;
    let shared = first.length;
    for (const list of rest) {
      let at = 0;
      while (at < shared && list[at] === first[at]) at++;
      shared = at;
    }
    if (shared > 0) names.set(provider, first.slice(0, shared).join(OPENCODE_SEPARATOR));
  }
  providerNameCache.set(reported, names);
  return names;
}

export function opencodeModelGroup(
  model: AgentModel,
  reported: ReadonlyArray<AgentModel>,
): string | undefined {
  const provider = opencodeProviderId(model.id);
  return provider === undefined
    ? undefined
    : (opencodeProviderNames(reported).get(provider) ?? provider);
}

export function opencodeModelName(
  model: AgentModel,
  reported: ReadonlyArray<AgentModel>,
): string | undefined {
  const provider = opencodeProviderId(model.id);
  const label = provider === undefined ? undefined : opencodeProviderNames(reported).get(provider);
  if (label === undefined || !model.name.startsWith(label + OPENCODE_SEPARATOR)) return undefined;
  return model.name.slice(label.length + OPENCODE_SEPARATOR.length).trim() || undefined;
}

export const opencodeRule: ModelRule = {
  matches: (agent) => isAgentNamed(agent, "opencode"),
  groupOf: (model, _custom, reported) => opencodeModelGroup(model, reported),
  nameOf: opencodeModelName,
};
