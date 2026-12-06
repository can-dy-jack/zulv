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

export type AgentProblem = "disabled" | "notInstalled" | "notSignedIn" | "failed";

/** 这个 Provider 现在为什么不能用;能用返回 null。顺序即优先级:关着、没装、确认过没登录、起不来。 */
export function agentProblem(agent: AgentInfo): AgentProblem | null {
  if (!agent.enabled) return "disabled";
  if (!agent.installed) return "notInstalled";
  if (agent.auth === "unauthenticated") return "notSignedIn";
  if (agent.status === "error") return "failed";
  return null;
}

/** 能用来开新对话:开着、装着、没确认过没登录、能起来(和服务端选默认 agent 的规则一致)。 */
export const isPickable = (agent: AgentInfo): boolean => agentProblem(agent) === null;

/** 新线程默认选哪个:上次选的(还在、能用)优先,否则服务端默认。 */
export function pickInitialAgent(list: AgentList, lastId: string | null): string {
  const last = list.agents.find((agent) => agent.id === lastId);
  return last !== undefined && isPickable(last) ? last.id : list.defaultAgentId;
}
