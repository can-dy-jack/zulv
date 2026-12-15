import type { AgentModel } from "@zulv/contracts";

/** 两个模型在同一组吗(没分组的都算同一组,界面上叫"其他")。 */
export const sameModelGroup = (a: Pick<AgentModel, "group">, b: Pick<AgentModel, "group">) =>
  (a.group ?? "") === (b.group ?? "");

/**
 * 同一组的模型排在一起:组按第一次出现的先后,组内保持原来的顺序;没分组的自成一段。
 * 和服务端 `pickerModels` 用的 `clusterByGroup` 同一个规则,所以设置里看到的顺序就是选择器里的顺序。
 */
export function clusterByGroup<T extends Pick<AgentModel, "group">>(models: ReadonlyArray<T>): T[] {
  if (!models.some((model) => model.group !== undefined)) return [...models];
  const buckets = new Map<string, T[]>();
  for (const model of models) {
    const key = model.group ?? "";
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [model]);
    else bucket.push(model);
  }
  return [...buckets.values()].flat();
}

/**
 * 分组标题放在哪个模型之前(模型 id → 组名):相邻两个模型的组不同就插一个标题。
 * 一个模型都没分组时不要标题;没分组的模型归在 `otherLabel` 下。
 */
export function modelHeadings(
  models: ReadonlyArray<Pick<AgentModel, "id" | "group">>,
  otherLabel: string,
): Map<string, string> {
  const headings = new Map<string, string>();
  if (!models.some((model) => model.group !== undefined)) return headings;
  let previous: string | null = null;
  for (const model of models) {
    const group = model.group ?? otherLabel;
    if (group !== previous) headings.set(model.id, group);
    previous = group;
  }
  return headings;
}
