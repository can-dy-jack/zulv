import type { AgentInfo, AgentList } from "@zulv/contracts";

const LAST_AGENT_KEY = "zulv.agent.last";

export const readLastAgent = (): string | null => {
  try {
    return localStorage.getItem(LAST_AGENT_KEY);
  } catch {
    return null;
  }
};

export const writeLastAgent = (agentId: string): void => {
  try {
    localStorage.setItem(LAST_AGENT_KEY, agentId);
  } catch {
    // 存不下就算了:下次回到服务端默认
  }
};

/** 能用来开新对话:装着,并且在设置里开着。 */
export const isPickable = (agent: AgentInfo): boolean => agent.available && agent.enabled;

/** 新线程默认选哪个:上次选的(还在、能用)优先,否则服务端默认。 */
export function pickInitialAgent(list: AgentList, lastId: string | null): string {
  const last = list.agents.find((agent) => agent.id === lastId);
  return last !== undefined && isPickable(last) ? last.id : list.defaultAgentId;
}
