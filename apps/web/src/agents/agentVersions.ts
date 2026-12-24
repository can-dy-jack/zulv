import type {
  AgentInfo,
  AgentPackageRole,
  AgentVersionEntry,
  AgentVersionList,
} from "@zulv/contracts";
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

/** 一键升级核对过的(有 `packages`)和没核对过的分开放。两组各自保持 `sortVersionEntries` 的顺序。 */
export function splitVerified(entries: ReadonlyArray<AgentVersionEntry>): {
  readonly verified: ReadonlyArray<AgentVersionEntry>;
  readonly unverified: ReadonlyArray<AgentVersionEntry>;
} {
  return {
    verified: entries.filter((entry) => entry.packages !== undefined),
    unverified: entries.filter((entry) => entry.packages === undefined),
  };
}

/** 现在能一键升级的一份安装:核对过的包,或没核对过但由 zulv 装的整个 Provider(`packageId` 为 null)。 */
export interface UpgradeCandidate {
  readonly key: string;
  readonly agentId: string;
  readonly packageId: AgentPackageRole | null;
}

/**
 * 侧栏入口上的数字:能一键升级的安装有几份。几个实例共用同一份安装(同一个 `key`)只算一次;
 * 关着的、没装的不算。
 */
export function upgradeCandidates(
  list: AgentVersionList | null,
  agents: ReadonlyMap<string, VersionAgent & Pick<AgentInfo, "setup">>,
): ReadonlyArray<UpgradeCandidate> {
  if (list === null) return [];
  const seen = new Set<string>();
  const result: UpgradeCandidate[] = [];
  const add = (candidate: UpgradeCandidate) => {
    if (seen.has(candidate.key)) return;
    seen.add(candidate.key);
    result.push(candidate);
  };
  for (const entry of list.versions) {
    const agent = agents.get(entry.agentId);
    if (agent?.installed === false || agent?.enabled === false) continue;
    if (entry.packages !== undefined) {
      for (const item of entry.packages)
        if (item.canUpgrade) add({ key: item.key, agentId: entry.agentId, packageId: item.id });
    } else if (canUpgradeVersionEntry(entry, agent)) {
      add({ key: `agent:${entry.agentId}`, agentId: entry.agentId, packageId: null });
    }
  }
  return result;
}
