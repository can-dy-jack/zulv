import type { AgentInfo, AgentVersionEntry } from "@zulv/contracts";
/** 一行的结论:界面据此选徽标和提示。 */
export type VersionVerdict =
  | { readonly kind: "latest" }
  | { readonly kind: "outdated" }
  | { readonly kind: "not-installed" }
  /** 关着的 Provider 不检查最新版本。 */
  | { readonly kind: "disabled" }
  /** 查最新版本时出错(有来源但没拿到)。 */
  | { readonly kind: "failed" }
  /** 没来源,或两边的版本号没法比较。 */
  | { readonly kind: "unknown" };
/** 界面里 Provider 的状态;不知道这个 Provider(列表还没到)就当成装了、开着。 */
export type VersionAgent = Pick<AgentInfo, "installed" | "enabled">;
export function versionVerdict(
  entry: AgentVersionEntry,
  agent: VersionAgent | undefined,
): VersionVerdict {
  if (agent?.installed === false) return { kind: "not-installed" };
  if (agent?.enabled === false) return { kind: "disabled" };
  if (entry.status === "latest") return { kind: "latest" };
  if (entry.status === "outdated") return { kind: "outdated" };
  return { kind: entry.message === undefined ? "unknown" : "failed" };
}
const rank = (entry: AgentVersionEntry, agent: VersionAgent | undefined): number => {
  const kind = versionVerdict(entry, agent).kind;
  return kind === "outdated"
    ? 0
    : kind === "failed"
      ? 1
      : kind === "not-installed" || kind === "disabled"
        ? 3
        : 2;
};
/** 有更新的排最前,其次查询失败的,没装的排最后;同一档保持服务端给的顺序(稳定排序)。 */
export function sortVersionEntries(
  entries: ReadonlyArray<AgentVersionEntry>,
  agents: ReadonlyMap<string, VersionAgent>,
): ReadonlyArray<AgentVersionEntry> {
  return entries
    .map((entry, index) => ({
      entry,
      index,
      rank: rank(entry, agents.get(entry.agentId)),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ entry }) => entry);
}

/** 列表上方的筛选:`issues` 把查询失败、无法判断、没装的归在一起。 */
export type VersionFilter = "all" | "outdated" | "latest" | "issues";
export const VERSION_FILTERS: ReadonlyArray<VersionFilter> = [
  "all",
  "outdated",
  "latest",
  "issues",
];
export const filterOfVerdict = (kind: VersionVerdict["kind"]): Exclude<VersionFilter, "all"> =>
  kind === "outdated" ? "outdated" : kind === "latest" ? "latest" : "issues";
export interface VersionSummary {
  readonly total: number;
  readonly outdated: number;
  readonly latest: number;
  readonly unknown: number;
  readonly failed: number;
  readonly notInstalled: number;
  readonly disabled: number;
  /** `unknown` + `failed` + `notInstalled` + `disabled`。 */
  readonly issues: number;
}
export function summarizeVersions(
  entries: ReadonlyArray<AgentVersionEntry>,
  agents: ReadonlyMap<string, VersionAgent>,
): VersionSummary {
  const counts = {
    outdated: 0,
    latest: 0,
    unknown: 0,
    failed: 0,
    "not-installed": 0,
    disabled: 0,
  };
  for (const entry of entries) counts[versionVerdict(entry, agents.get(entry.agentId)).kind] += 1;
  return {
    total: entries.length,
    outdated: counts.outdated,
    latest: counts.latest,
    unknown: counts.unknown,
    failed: counts.failed,
    notInstalled: counts["not-installed"],
    disabled: counts.disabled,
    issues: counts.unknown + counts.failed + counts["not-installed"] + counts.disabled,
  };
}
export function filterVersionEntries(
  entries: ReadonlyArray<AgentVersionEntry>,
  agents: ReadonlyMap<string, VersionAgent>,
  filter: VersionFilter,
): ReadonlyArray<AgentVersionEntry> {
  if (filter === "all") return entries;
  return entries.filter(
    (entry) => filterOfVerdict(versionVerdict(entry, agents.get(entry.agentId)).kind) === filter,
  );
}

/**
 * agent 本体那一行的最新版本要不要标成"有更新"。`entry.status` 把适配器也算进去了,
 * 所以只靠适配器有更新的时候,agent 这一行(当前版本已经等于最新版本)不该标。
 */
export function agentLineOutdated(entry: AgentVersionEntry): boolean {
  if (entry.status !== "outdated") return false;
  if (entry.adapter?.status !== "outdated") return true;
  return entry.current !== null && entry.latest !== null && entry.current !== entry.latest;
}

/**
 * 这一行能不能在弹窗里直接点"升级":必须是 zulv 管理的安装且有可升级的新版本。
 * 走 ACP 适配器(Claude Code、Codex)时,zulv 装的是适配器包,所以看适配器本身有没有新版本。
 */
export function canUpgradeVersionEntry(
  entry: AgentVersionEntry,
  agent: (VersionAgent & Pick<AgentInfo, "setup">) | undefined,
): boolean {
  if (agent?.installed === false || agent?.enabled === false) return false;
  if (agent?.setup?.canUpgrade !== true) return false;
  return entry.adapter !== undefined
    ? entry.adapter.status === "outdated"
    : entry.status === "outdated";
}
