import { createStore } from "@zulv/client-runtime/store";
import type {
  AgentInfo,
  AgentKind,
  AgentList,
  AgentModel,
  AgentModelState,
  ProbeResult,
} from "@zulv/contracts";
import { useSyncExternalStore } from "react";
import { connection } from "./runtime.ts";

const store = createStore<AgentList | null>(null);

/** 重新向服务端要一份 agent 列表(可用性是服务端每次现算的)。 */
export function refreshAgents(): Promise<void> {
  return connection.request("listAgents").then(
    (list) => store.setState(list),
    () => {},
  );
}

let wasOpen = false;
const onStatus = () => {
  const open = connection.getStatus() === "open";
  if (open && !wasOpen) void refreshAgents();
  wasOpen = open;
};
connection.subscribeStatus(onStatus);
onStatus();

/** 服务端的 agent 列表;还没拿到时为 null。 */
export const useAgents = (): AgentList | null =>
  useSyncExternalStore(store.subscribe, store.getState);

/** 线程用的 agent:旧线程没有记录,当作服务端默认。找不到(已被删除)返回 undefined。 */
export const agentOfThread = (
  list: AgentList,
  agentId: string | undefined,
): AgentInfo | undefined =>
  list.agents.find((agent) => agent.id === (agentId ?? list.defaultAgentId));

export async function saveAgent(params: {
  agentId?: string;
  name: string;
  kind: AgentKind;
  command: string;
}): Promise<AgentInfo> {
  const saved = await connection.request("saveAgent", params);
  await refreshAgents();
  return saved;
}

export async function removeAgent(agentId: string): Promise<void> {
  await connection.request("removeAgent", { agentId });
  await refreshAgents();
}

export const probeAgent = (agentId: string): Promise<ProbeResult> =>
  connection.request("probeAgent", { agentId });

export const getAgentModels = (agentId: string): Promise<AgentModelState> =>
  connection.request("getAgentModels", { agentId });

/** 手动读取 agent 报告的完整模型清单(服务端会 spawn 它);读不出来会抛错。 */
export const fetchAgentModels = (agentId: string): Promise<AgentModelState> =>
  connection.request("fetchAgentModels", { agentId });

/** 改隐藏的模型 id、手动添加的模型和/或手动排的顺序(各自整份替换),并刷新 agent 列表让选择器马上更新。 */
export async function updateAgentModels(
  agentId: string,
  patch: {
    hidden?: ReadonlyArray<string>;
    custom?: ReadonlyArray<AgentModel>;
    order?: ReadonlyArray<string>;
  },
): Promise<AgentModelState> {
  const state = await connection.request("updateAgentModels", { agentId, ...patch });
  await refreshAgents();
  return state;
}

/** 收藏/取消收藏一个模型(收藏的排在前面,选择器里有"收藏"页)。 */
export async function setModelFavorite(
  agentId: string,
  modelId: string,
  favorite: boolean,
): Promise<AgentModelState> {
  const state = await connection.request("setModelFavorite", { agentId, modelId, favorite });
  await refreshAgents();
  return state;
}

export async function setAgentEnabled(agentId: string, enabled: boolean): Promise<void> {
  await connection.request("setAgentEnabled", { agentId, enabled });
  await refreshAgents();
}
