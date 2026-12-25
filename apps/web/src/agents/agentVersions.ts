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
/** 用于展示和搜索的最小 Provider 字段。 */
export type VersionDisplayAgent = VersionAgent &
  Pick<AgentInfo, "id" | "name"> & {
    readonly color?: string | undefined;
  };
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

/** 一个共用同一份物理安装的已验证 Provider 分组(多账号实例去重)。 */
export interface VerifiedGroup {
  readonly entry: AgentVersionEntry;
  readonly sharedWith: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly color?: string | undefined;
  }>;
}

/**
 * 把指向完全相同物理安装(相同的启用状态 + 相同的包列表 `key`)的多实例合并成一组,
 * 避免同一套二进制在弹窗里重复渲染成多张一样的卡片;路径不同(例如单独设了 CLI 路径)的保留为独立项。
 */
export function groupSharedVerified(
  entries: ReadonlyArray<AgentVersionEntry>,
  agents: ReadonlyMap<string, VersionDisplayAgent>,
): ReadonlyArray<VerifiedGroup> {
  const bySignature = new Map<
    string,
    {
      entry: AgentVersionEntry;
      sharedWith: Array<{
        readonly id: string;
        readonly name: string;
        readonly color?: string | undefined;
      }>;
    }
  >();
  const result: Array<{
    entry: AgentVersionEntry;
    sharedWith: Array<{
      readonly id: string;
      readonly name: string;
      readonly color?: string | undefined;
    }>;
  }> = [];
  for (const entry of entries) {
    const packages = entry.packages ?? [];
    const agent = agents.get(entry.agentId);
    const enabled = agent?.enabled !== false;
    // 没有任何包可比时不合并
    const signature =
      packages.length === 0
        ? `solo:${entry.agentId}`
        : `${enabled ? "on" : "off"}\0${packages.map((item) => `${item.id}:${item.key}`).join("\x1f")}`;
    const existing = bySignature.get(signature);
    if (existing !== undefined) {
      existing.sharedWith.push({
        id: entry.agentId,
        name: agent?.name ?? entry.agentId,
        ...(agent?.color === undefined ? {} : { color: agent.color }),
      });
      continue;
    }
    const group = { entry, sharedWith: [] };
    bySignature.set(signature, group);
    result.push(group);
  }
  return result;
}

export type VersionFilter = "all" | "outdated" | "latest" | "other";

/** 决定一条版本记录归入哪个筛选分组;`stickyKeys` 让本轮正在升级或刚升完的条目留在「可更新」里,避免点完瞬间消失。 */
export function entryFilterBucket(
  entry: AgentVersionEntry,
  agent: VersionAgent | undefined,
  stickyKeys: ReadonlySet<string> = new Set(),
): Exclude<VersionFilter, "all"> {
  if (entry.packages !== undefined) {
    const hasSticky = entry.packages.some((item) => item.upgrading || stickyKeys.has(item.key));
    if (hasSticky) return "outdated";
    if (agent?.enabled === false) return "other";
    const anyInstalled = entry.packages.some((item) => item.path !== null);
    if (!anyInstalled) return "other";
    if (entry.packages.some((item) => item.status === "outdated")) return "outdated";
    if (entry.packages.some((item) => item.message !== undefined)) return "other";
    if (entry.packages.some((item) => item.status === "latest")) return "latest";
    return "other";
  }
  if (stickyKeys.has(`agent:${entry.agentId}`)) return "outdated";
  const kind = versionVerdict(entry, agent).kind;
  if (kind === "outdated") return "outdated";
  if (kind === "latest") return "latest";
  return "other";
}

export function matchesVersionFilter(
  entry: AgentVersionEntry,
  agent: VersionAgent | undefined,
  filter: VersionFilter,
  stickyKeys: ReadonlySet<string> = new Set(),
): boolean {
  if (filter === "all") return true;
  return entryFilterBucket(entry, agent, stickyKeys) === filter;
}

export function matchesVersionQuery(
  entry: AgentVersionEntry,
  agent: Pick<VersionDisplayAgent, "name"> | undefined,
  query: string,
  sharedWith: ReadonlyArray<{ readonly id: string; readonly name: string }> = [],
): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystacks: string[] = [entry.agentId];
  if (agent?.name !== undefined) haystacks.push(agent.name);
  for (const sibling of sharedWith) {
    haystacks.push(sibling.id, sibling.name);
  }
  if (entry.adapter !== undefined) haystacks.push(entry.adapter.package);
  for (const item of entry.packages ?? []) {
    haystacks.push(item.package, item.product, item.method);
    if (item.path !== null) haystacks.push(item.path);
  }
  return haystacks.some((text) => text.toLowerCase().includes(needle));
}

export interface VersionFilterCounts {
  readonly all: number;
  readonly outdated: number;
  readonly latest: number;
  readonly other: number;
}

export function versionFilterCounts(
  verifiedGroups: ReadonlyArray<VerifiedGroup>,
  unverified: ReadonlyArray<AgentVersionEntry>,
  agents: ReadonlyMap<string, VersionAgent>,
  stickyKeys: ReadonlySet<string> = new Set(),
): VersionFilterCounts {
  let outdated = 0;
  let latest = 0;
  let other = 0;
  const countEntry = (entry: AgentVersionEntry) => {
    const bucket = entryFilterBucket(entry, agents.get(entry.agentId), stickyKeys);
    if (bucket === "outdated") outdated += 1;
    else if (bucket === "latest") latest += 1;
    else other += 1;
  };
  for (const group of verifiedGroups) countEntry(group.entry);
  for (const entry of unverified) countEntry(entry);
  return { all: verifiedGroups.length + unverified.length, outdated, latest, other };
}

/** 展示路径时把常见主目录前缀缩成 `~`,便于一眼看到尾部文件名;完整路径仍保留在提示和复制里。 */
export function formatDisplayPath(path: string): string {
  const unix = /^\/(?:Users|home)\/[^/]+(\/.*)$/.exec(path);
  if (unix !== null) return `~${unix[1]}`;
  const win = /^[A-Za-z]:\\Users\\[^\\]+(\\.*)$/.exec(path);
  if (win !== null) return `~${win[1]}`;
  return path;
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
