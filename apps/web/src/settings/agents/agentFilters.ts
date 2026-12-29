import type { AgentInfo } from "@zulv/contracts";
import { agentProblem } from "../../agents/agentChoice.ts";

export type ProviderFilterMode = "all" | "enabled" | "attention";
export type ModelFilterMode = "all" | "favorite" | "visible" | "hidden" | "custom";
export type AgentDetailTab = "overview" | "models" | "quota" | "customize" | "advanced";

export function formatAgentAccount(agent: AgentInfo): string | null {
  if (agent.account === undefined) return null;
  return agent.account.detail === undefined
    ? agent.account.label
    : `${agent.account.label} (${agent.account.detail})`;
}

/** 已启用但存在未安装、未登录或检测失败的供应商，归入“需处理”。 */
export function needsAgentAttention(agent: AgentInfo): boolean {
  const problem = agentProblem(agent);
  return problem === "notInstalled" || problem === "notSignedIn" || problem === "failed";
}

export function providerCounts(agents: readonly AgentInfo[]): {
  readonly all: number;
  readonly enabled: number;
  readonly attention: number;
} {
  let enabled = 0;
  let attention = 0;
  for (const agent of agents) {
    if (agent.enabled) enabled++;
    if (needsAgentAttention(agent)) attention++;
  }
  return { all: agents.length, enabled, attention };
}

export function filterProviders(
  agents: readonly AgentInfo[],
  query: string,
  mode: ProviderFilterMode,
): AgentInfo[] {
  const needle = query.trim().toLowerCase();
  return agents.filter((agent) => {
    if (mode === "enabled" && !agent.enabled) return false;
    if (mode === "attention" && !needsAgentAttention(agent)) return false;
    if (needle === "") return true;
    return (
      agent.name.toLowerCase().includes(needle) ||
      agent.id.toLowerCase().includes(needle) ||
      (agent.account?.label.toLowerCase().includes(needle) ?? false) ||
      (agent.account?.detail?.toLowerCase().includes(needle) ?? false)
    );
  });
}

export function matchesModelFilter(
  mode: ModelFilterMode,
  flags: { readonly favorite: boolean; readonly hidden: boolean; readonly custom: boolean },
): boolean {
  switch (mode) {
    case "all":
      return true;
    case "favorite":
      return flags.favorite;
    case "visible":
      return flags.custom || !flags.hidden;
    case "hidden":
      return !flags.custom && flags.hidden;
    case "custom":
      return flags.custom;
  }
}

export function envEquals(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

/** 内置的模拟供应商(测试用),界面上要标出来。 */
export const isSimulatedAgent = (agent: AgentInfo): boolean => agent.id === "demo" && agent.builtin;

export function availableTabsForAgent(
  agent: AgentInfo,
  supportsQuota = false,
): readonly AgentDetailTab[] {
  if (agent.id === "demo") return ["overview", "models", "customize"];
  return supportsQuota
    ? ["overview", "models", "quota", "customize", "advanced"]
    : ["overview", "models", "customize", "advanced"];
}
