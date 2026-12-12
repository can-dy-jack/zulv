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

/**
 * 侧栏里的 Provider(和 Dispatch 一样):开着的都列出,没装的灰掉;关掉的不列,
 * 但对话正在用的那个即使关了也列出(灰掉),好让人看出来它在用什么。
 */
export function sidebarAgents(list: AgentList, currentAgentId: string | null): AgentInfo[] {
  return list.agents.filter((agent) => agent.enabled || agent.id === currentAgentId);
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
      const haystack = [row.name ?? defaultLabel, row.modelId ?? "", row.agent.name]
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
