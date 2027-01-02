import { createStore } from "@zulv/client-runtime/store";
import type {
  AgentAccountImport,
  AcpRegistryAgent,
  AgentAuthResponse,
  AgentAuthState,
  AcpRegistryPrepareResult,
  AcpRegistrySearchResult,
  AcpRegistrySource,
  AgentEnv,
  AgentInstallProgress,
  AgentInfo,
  AgentKind,
  AgentList,
  AgentModel,
  AgentModelState,
  AgentPackageRole,
  AgentProfile,
  AgentSource,
  AgentVersionList,
  ProbeResult,
} from "@zulv/contracts";
import { useSyncExternalStore } from "react";
import { connection } from "../state/runtime.ts";
import { sortByIds } from "./agentOrder.ts";

const store = createStore<AgentList | null>(null);
const versionsStore = createStore<AgentVersionList | null>(null);
let versionsInflight: Promise<AgentVersionList> | null = null;

/** 拉取各 Provider 当前版本与最新版本(服务端对最新版本有 1 小时缓存);非强刷的并发调用共享同一次请求。 */
export function loadAgentVersions(refresh = false): Promise<AgentVersionList> {
  if (!refresh && versionsInflight !== null) return versionsInflight;
  const task = connection.request("getAgentVersions", { refresh }).then((result) => {
    versionsStore.setState(result);
    return result;
  });
  if (!refresh) {
    const tracked = task.finally(() => {
      if (versionsInflight === tracked) versionsInflight = null;
    });
    versionsInflight = tracked;
    return tracked;
  }
  return task;
}

/** 已查到的 Provider 版本列表;还没查过时为 null。 */
export const useAgentVersions = (): AgentVersionList | null =>
  useSyncExternalStore(versionsStore.subscribe, versionsStore.getState);

/** 重新向服务端要一份 agent 列表(状态是服务端缓存的上次检查结果,命令在不在 PATH 里是每次现算的)。 */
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

// 服务端会在后台定时检查 Provider 状态,没有推送,所以页面开着时隔一会儿、切回来时各拉一次(拉的是缓存,不会 spawn)
const POLL_MS = 30_000;
if (typeof document !== "undefined") {
  const visible = () => document.visibilityState === "visible" && connection.getStatus() === "open";
  setInterval(() => {
    if (visible()) void refreshAgents();
  }, POLL_MS);
  document.addEventListener("visibilitychange", () => {
    if (visible()) void refreshAgents();
  });
}

// 有 Provider 在安装时(几十秒)拉得勤一点,别的设备上点的安装也能看到进度
setInterval(() => {
  const installing = store.getState()?.agents.some((agent) => agent.setup?.installing) ?? false;
  if (installing && typeof document !== "undefined" && document.visibilityState === "visible")
    void refreshAgents();
}, 3000);

/** 让服务端重新检查 Provider 的状态(版本、能否启动、登录状态);不传 id 就检查全部。会 spawn 进程,只有 admin 能调。 */
export async function checkAgents(agentId?: string): Promise<void> {
  store.setState(await connection.request("checkAgents", agentId === undefined ? {} : { agentId }));
  if (versionsStore.getState() !== null) void loadAgentVersions(false).catch(() => {});
}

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

/** 在 ACP 官方 Registry 里搜索(服务端联网;只列能装的)。 */
export const searchAcpRegistry = (
  query: string,
  limit?: number,
): Promise<AcpRegistrySearchResult> =>
  connection.request("searchAcpRegistry", limit === undefined ? { query } : { query, limit });

/** 把 Registry 里的 agent 装到 zulv 自己的目录(服务端跑 npm,要几十秒;装完才返回)。 */
export const prepareAcpRegistryAgent = (
  registryId: string,
  source?: AcpRegistrySource,
): Promise<AcpRegistryPrepareResult> =>
  connection.request(
    "prepareAcpRegistryAgent",
    source === undefined ? { registryId } : { registryId, source },
  );

/** `prepareAcpRegistryAgent` 进行中的进度(它要等装完才返回,界面轮询这个);没在装是 null。 */
export const getAcpRegistryInstallProgress = (
  registryId: string,
): Promise<AgentInstallProgress | null> =>
  connection.request("getAcpRegistryInstallProgress", { registryId });

export type { AcpRegistryAgent };

/** 添加一个 Provider 实例(内置预设的默认槽或额外实例、本地命令);成功后刷新列表。 */
export async function addAgent(params: {
  source: AgentSource;
  base?: string;
  agentId?: string;
  name?: string;
  kind?: AgentKind;
  command?: string;
  env?: AgentEnv;
  profile?: AgentProfile;
  color?: string;
}): Promise<AgentInfo> {
  const added = await connection.request("addAgent", params);
  await refreshAgents();
  return added;
}

/** 从账号 JSON 建实例;成功与否都刷新列表(失败的会在服务端删掉)。 */
export async function importAgentAccounts(params: {
  base: string;
  json: string;
  shareConfig?: boolean;
}): Promise<AgentAccountImport> {
  const result = await connection.request("importAgentAccounts", params);
  await refreshAgents();
  return result;
}

export const getAgentEnv = (agentId: string): Promise<AgentEnv> =>
  connection.request("getAgentEnv", { agentId });

export async function setAgentEnv(agentId: string, env: AgentEnv): Promise<AgentInfo> {
  const info = await connection.request("setAgentEnv", { agentId, env });
  await refreshAgents();
  return info;
}

export async function setAgentProfile(agentId: string, profile: AgentProfile): Promise<AgentInfo> {
  const info = await connection.request("setAgentProfile", { agentId, profile });
  await refreshAgents();
  return info;
}

export async function setAgentColor(agentId: string, color: string | null): Promise<AgentInfo> {
  const info = await connection.request("setAgentColor", { agentId, color });
  await refreshAgents();
  return info;
}

/** 设置或清除图标(`brand:<品牌>` 或 PNG 的 data URL);null 回到自动识别。 */
export async function setAgentIcon(agentId: string, icon: string | null): Promise<AgentInfo> {
  const info = await connection.request("setAgentIcon", { agentId, icon });
  await refreshAgents();
  return info;
}

/** 删除额外实例;内置默认槽是重置。 */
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
    /** 这个 Provider 的套餐 id;null 是清掉。 */
    plan?: string | null;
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
  if (versionsStore.getState() !== null) void loadAgentVersions(false).catch(() => {});
}

/** 拖拽排序:先按新顺序本地显示,服务端存好后以它返回的列表为准;失败就拉回原样。 */
export async function reorderAgents(agentIds: ReadonlyArray<string>): Promise<void> {
  const before = store.getState();
  if (before !== null) store.setState({ ...before, agents: sortByIds(before.agents, agentIds) });
  try {
    store.setState(await connection.request("reorderAgents", { agentIds }));
  } catch (error) {
    await refreshAgents();
    throw error;
  }
}
/** 把 Provider 装到 zulv 自己的目录里(服务端跑 npm,要几十秒;装完才返回)。失败也刷新一次列表,好看到失败原因。 */
export async function installAgent(agentId: string): Promise<void> {
  try {
    store.setState(await connection.request("installAgent", { agentId }));
    if (versionsStore.getState() !== null) void loadAgentVersions(false).catch(() => {});
  } catch (error) {
    await refreshAgents();
    throw error;
  }
}

export async function cancelAgentInstall(agentId: string): Promise<void> {
  store.setState(await connection.request("cancelAgentInstall", { agentId }));
}

/** 删掉 zulv 装的那份(不碰用户自己装的)。 */
export async function removeAgentInstall(agentId: string): Promise<void> {
  store.setState(await connection.request("removeAgentInstall", { agentId }));
  if (versionsStore.getState() !== null) void loadAgentVersions(false).catch(() => {});
}

/** 把 zulv 管理的 Provider 手动升级到最新版本;失败也刷新一次列表,好看到状态。 */
export async function upgradeAgent(
  agentId: string,
): Promise<{ readonly upgraded: boolean; readonly version: string }> {
  try {
    const result = await connection.request("upgradeAgent", { agentId });
    store.setState(result.agents);
    if (versionsStore.getState() !== null) await loadAgentVersions(false).catch(() => {});
    return { upgraded: result.upgraded, version: result.version };
  } catch (error) {
    await refreshAgents();
    throw error;
  }
}

/** 一个正在进行的升级:`packageId` 为 null 时是整个 Provider(zulv 装的那份,走 `upgradeAgent`)。 */
export interface RunningUpgrade {
  readonly agentId: string;
  readonly packageId: AgentPackageRole | null;
}
const upgradesStore = createStore<ReadonlyMap<string, RunningUpgrade>>(new Map());
/** 这个客户端发起、还没结束的升级(键是 `AgentVersionPackage.key`,整个 Provider 是 `agent:<id>`)。 */
export const useRunningUpgrades = (): ReadonlyMap<string, RunningUpgrade> =>
  useSyncExternalStore(upgradesStore.subscribe, upgradesStore.getState);
async function tracked<T>(key: string, upgrade: RunningUpgrade, run: () => Promise<T>): Promise<T> {
  upgradesStore.setState((prev) => new Map(prev).set(key, upgrade));
  try {
    return await run();
  } finally {
    upgradesStore.setState((prev) => {
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }
}
/** 升级整个 Provider(zulv 装的那份),期间记在 `useRunningUpgrades` 里。 */
export const upgradeAgentTracked = (agentId: string) =>
  tracked(`agent:${agentId}`, { agentId, packageId: null }, () => upgradeAgent(agentId));
/**
 * 升级一键升级核对过的 Provider 的某个包(Claude Code 的 ACP 适配器或 CLI):服务端按原来的安装方式升级,
 * 装完才返回,顺带给回新的 Provider 列表和版本列表。
 */
export function upgradeAgentPackage(
  agentId: string,
  packageId: AgentPackageRole,
  key: string,
): Promise<{ readonly upgraded: boolean; readonly version: string | null }> {
  return tracked(key, { agentId, packageId }, async () => {
    try {
      const result = await connection.request("upgradeAgentPackage", { agentId, packageId });
      store.setState(result.agents);
      versionsStore.setState(result.versions);
      return { upgraded: result.upgraded, version: result.version };
    } catch (error) {
      await refreshAgents();
      await loadAgentVersions(false).catch(() => {});
      throw error;
    }
  });
}

/** 某个 Provider 的登录状态和方式(服务端按需 spawn 它读 authMethods);登录进行中靠轮询它拿进度。 */
export const getAgentAuth = (agentId: string): Promise<AgentAuthState> =>
  connection.request("getAgentAuth", { agentId });

export const startAgentAuth = (agentId: string, methodId: string): Promise<AgentAuthState> =>
  connection.request("startAgentAuth", { agentId, methodId });

export const respondAgentAuth = (
  agentId: string,
  flowId: string,
  interactionId: string,
  response: AgentAuthResponse,
): Promise<AgentAuthState> =>
  connection.request("respondAgentAuth", { agentId, flowId, interactionId, response });

export const cancelAgentAuth = (agentId: string): Promise<AgentAuthState> =>
  connection.request("cancelAgentAuth", { agentId });

export const logoutAgent = (agentId: string): Promise<AgentAuthState> =>
  connection.request("logoutAgent", { agentId });
