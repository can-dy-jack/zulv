import type { AgentInfo, AgentVersionEntry } from "@zulv/contracts";
/** 一行的结论:界面据此选徽标和提示。 */
export type VersionVerdict =
  | { readonly kind: "latest" }
  | { readonly kind: "outdated" }
  | { readonly kind: "not-installed" }
  /** 查最新版本时出错(有来源但没拿到)。 */
  | { readonly kind: "failed" }
  /** 没来源,或两边的版本号没法比较。 */
  | { readonly kind: "unknown" };
export function versionVerdict(entry: AgentVersionEntry, installed: boolean): VersionVerdict {
  if (!installed) return { kind: "not-installed" };
  if (entry.status === "latest") return { kind: "latest" };
  if (entry.status === "outdated") return { kind: "outdated" };
  return { kind: entry.message === undefined ? "unknown" : "failed" };
}
const rank = (entry: AgentVersionEntry, installed: boolean): number => {
  const kind = versionVerdict(entry, installed).kind;
  return kind === "outdated" ? 0 : kind === "failed" ? 1 : kind === "not-installed" ? 3 : 2;
};
/** 有更新的排最前,其次查询失败的,没装的排最后;同一档保持服务端给的顺序(稳定排序)。 */
export function sortVersionEntries(
  entries: ReadonlyArray<AgentVersionEntry>,
  agents: ReadonlyMap<string, Pick<AgentInfo, "installed">>,
): ReadonlyArray<AgentVersionEntry> {
  return entries
    .map((entry, index) => ({
      entry,
      index,
      rank: rank(entry, agents.get(entry.agentId)?.installed ?? true),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ entry }) => entry);
}
