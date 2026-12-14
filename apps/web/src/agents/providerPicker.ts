import type { AgentInfo, AgentList, AgentModel } from "@zulv/contracts";
import { isPickable } from "./agentChoice.ts";

/** 选择器里的一项:某个 Provider 的某个模型;`modelId` 为 null 是 Provider 自己的默认模型。 */
export interface PickerSelection {
  readonly agentId: string;
  readonly modelId: string | null;
}

export interface PickerRow extends PickerSelection {
  readonly key: string;
  readonly agent: AgentInfo;
  /** 模型名;默认模型为 null(由界面翻译)。 */
  readonly name: string | null;
  readonly description?: string;
  /** 模型本身(带能力信息);默认模型是 agent 上次报告的默认,不知道就没有。 */
  readonly model?: AgentModel;
  readonly favorite: boolean;
}

/** 收藏页的标签 id(和 Provider id 不会冲突:Provider id 不会以冒号开头)。 */
export const FAVORITES_TAB = ":favorites";

export const rowKey = ({ agentId, modelId }: PickerSelection): string =>
  `${agentId}\u0000${modelId ?? ""}`;

/** 同品牌/同来源的归组键:内置预设和 ACP Registry 按 `base ?? id` 归组,本地命令各自独立。 */
export function providerGroupKey(agent: Pick<AgentInfo, "id" | "source" | "base">): string {
  return agent.source === "command"
    ? `command:${agent.id}`
    : `${agent.source}:${agent.base ?? agent.id}`;
}

export interface SidebarGroup {
  readonly key: string;
  /** 该组排在最前的实例(决定图标和分组位置)。 */
  readonly primary: AgentInfo;
  readonly agents: ReadonlyArray<AgentInfo>;
}

/**
 * 侧栏里的 Provider(和 Dispatch 一样):开着的都列出,没装的灰掉;关掉的不列,
 * 但对话正在用的那个即使关了也列出(灰掉),好让人看出来它在用什么。
 */
export function sidebarAgents(list: AgentList, currentAgentId: string | null): AgentInfo[] {
  return list.agents.filter((agent) => agent.enabled || agent.id === currentAgentId);
}

/** 把侧栏的实例按供应商归组(保持首次出现的顺序):同品牌多账号在左侧只占一个图标,展开后在顶部切账号。 */
export function groupSidebarAgents(list: AgentList, currentAgentId: string | null): SidebarGroup[] {
  const groups: Array<{ key: string; primary: AgentInfo; agents: AgentInfo[] }> = [];
  const byKey = new Map<string, { key: string; primary: AgentInfo; agents: AgentInfo[] }>();
  for (const agent of sidebarAgents(list, currentAgentId)) {
    const key = providerGroupKey(agent);
    let group = byKey.get(key);
    if (group === undefined) {
      group = { key, primary: agent, agents: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.agents.push(agent);
  }
  return groups;
}

/** 点左侧某个品牌图标时落到该组的哪个账号:当前对话在用的优先,其次第一个可用的,最后第一个。 */
export function pickGroupAgent(group: SidebarGroup, currentAgentId: string | null): AgentInfo {
  if (currentAgentId !== null) {
    const current = group.agents.find((agent) => agent.id === currentAgentId);
    if (current !== undefined) return current;
  }
  return group.agents.find(isPickable) ?? group.primary;
}

/**
 * 紧凑位置(触发器、搜索行)区分同品牌多账号用的短标签:
 * 若同组里有重名实例(例如用户保留了默认名 "Codex"),优先用账号邮箱/用户名或实例 ID 区分。
 */
export function compactAccountLabel(agent: AgentInfo, siblings: ReadonlyArray<AgentInfo>): string {
  const duplicateName = siblings.filter((item) => item.name === agent.name).length > 1;
  if (duplicateName) return agent.account?.label ?? agent.id;
  return agent.name;
}

const rowsOf = (agent: AgentInfo): PickerRow[] => {
  const favorites = new Set(agent.favoriteModels);
  return [
    {
      key: rowKey({ agentId: agent.id, modelId: null }),
      agentId: agent.id,
      modelId: null,
      agent,
      name: null,
      ...(agent.defaultModel === undefined ? {} : { model: agent.defaultModel }),
      favorite: false,
    },
    ...agent.models.map((model) => ({
      key: rowKey({ agentId: agent.id, modelId: model.id }),
      agentId: agent.id,
      modelId: model.id,
      agent,
      name: model.name,
      ...(model.description === undefined ? {} : { description: model.description }),
      model,
      favorite: favorites.has(model.id),
    })),
  ];
};

/** 某一页的行:收藏页是各 Provider 收藏的模型(按 Provider 顺序),Provider 页是它的默认模型加上可选的模型。 */
export function tabRows(list: AgentList, tab: string): PickerRow[] {
  if (tab === FAVORITES_TAB)
    return list.agents
      .filter(isPickable)
      .flatMap((agent) => rowsOf(agent).filter((row) => row.favorite));
  const agent = list.agents.find((candidate) => candidate.id === tab);
  return agent === undefined ? [] : rowsOf(agent);
}

/**
 * Provider 页里分组标题放在哪一行之前(行的 key → 组名):相邻两个模型的组不同就插一个标题。
 * 一个模型都没分组时不要标题;没分组的模型归在 `otherLabel` 下。"默认模型"那行不参与(它不属于任何组)。
 */
export function groupHeadings(
  rows: ReadonlyArray<PickerRow>,
  otherLabel: string,
): Map<string, string> {
  const headings = new Map<string, string>();
  if (!rows.some((row) => row.modelId !== null && row.model?.group !== undefined)) return headings;
  let previous: string | null = null;
  for (const row of rows) {
    if (row.modelId === null) continue;
    const group = row.model?.group ?? otherLabel;
    if (group !== previous) headings.set(row.key, group);
    previous = group;
  }
  return headings;
}

/**
 * 搜索:跨所有能用的 Provider(加上当前的),按模型名、id 和 Provider 名匹配;每个词都要命中。
 * `defaultLabel` 让"默认模型"也能被搜到。
 */
export function searchRows(
  list: AgentList,
  query: string,
  currentAgentId: string | null,
  defaultLabel: string,
): PickerRow[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return list.agents
    .filter((agent) => isPickable(agent) || agent.id === currentAgentId)
    .flatMap(rowsOf)
    .filter((row) => {
      const haystack = [
        row.name ?? defaultLabel,
        row.modelId ?? "",
        row.agent.name,
        row.agent.account?.label ?? "",
        row.agent.account?.detail ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
}

/** 打开时停在哪一页:停在当前使用的 Provider(找不到时退回默认 Provider)。 */
export function initialTab(list: AgentList, currentAgentId: string | null): string {
  if (currentAgentId !== null && list.agents.some((agent) => agent.id === currentAgentId))
    return currentAgentId;
  return list.defaultAgentId;
}

/**
 * 把滚动容器里的目标项滚到尽量居中可见的 scrollTop;抵消弹层进场时的 CSS 缩放,并夹在 [0, max] 内。
 */
export function centeredScrollTop(input: {
  readonly containerTop: number;
  readonly containerHeight: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly targetTop: number;
  readonly targetHeight: number;
}): number {
  if (input.clientHeight <= 0 || input.containerHeight <= 0 || input.targetHeight <= 0)
    return input.scrollTop;
  const scale = input.containerHeight / input.clientHeight;
  const top = (input.targetTop - input.containerTop) / scale + input.scrollTop;
  const targetHeight = input.targetHeight / scale;
  const centered = top - (input.clientHeight - targetHeight) / 2;
  const max = Math.max(0, input.scrollHeight - input.clientHeight);
  return Math.min(max, Math.max(0, centered));
}
