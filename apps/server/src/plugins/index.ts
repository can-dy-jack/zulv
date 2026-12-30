import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  MANUAL_SERVER_NAME,
  type ManualMcpServer,
  type PluginContents,
  type PluginHookRun,
  type PluginInfo,
  type PluginKeyValue,
  type PluginList,
  type PluginOrigin,
  type PluginPreview,
  type PluginServerConfig,
  type PluginServerInfo,
  type PluginSource,
} from "@zulv/contracts";
import {
  deliveredServerName,
  effectsChanged,
  expandPlaceholders,
  headersProblem,
  pluginEffects,
  pluginTitle,
  schemaUrl,
  uniqueNames,
  type HookEvent,
  type PluginMcpServer,
} from "@zulv/plugins";
import type { HookInvocation } from "./runner.ts";
import type { McpServerConfig, SessionExtras } from "@zulv/provider-core/server/adapter";
import {
  HOOK_TOKEN_ENV,
  HOOK_URL_ENV,
  shellQuote,
  writeBridge,
  writeOpencodePlugin,
  writeDeepseekPlugin,
  writePiHookExtension,
} from "./bridge.ts";
import { deliveryFor, type BridgeFormatId } from "./deliver.ts";
import { createCodexTrust, type CodexLaunch } from "./codexTrust.ts";
import { launchSpec } from "@zulv/provider-core/server/launch";
import { RpcError } from "../errors.ts";
import { ref } from "../messages.ts";
import { nowIso, tx, type Db } from "../persistence/db.ts";
import { hashTree, isInside, PluginSourceError, treeSignature } from "./files.ts";
import { encodeLaunchPlan, writeLauncher, type LaunchPlan } from "./launcher.ts";
import { loadPlugin, type LoadedPlugin } from "./loader.ts";
import type { SkillEntry } from "./skillTool.ts";
import { fetchSource } from "./sources.ts";
import {
  deletePluginRows,
  deleteServerConfigs,
  getPluginRow,
  getServerConfig,
  listPluginRows,
  listProjectOverrides,
  listServerConfigs,
  putServerConfig,
  listHookRuns,
  recordHookRun,
  setPluginEnabled,
  setPluginAutoApprove,
  setPluginFailClosed,
  setPluginStatus,
  setProjectOverride,
  upsertPluginRow,
  type HookRunRow,
  type PluginRow,
  type ServerConfigRow,
} from "./store.ts";

/** 内置的 zulv MCP 在插件列表里的名字;插件不能叫这个。 */
export const BUILTIN_PLUGIN = "zulv";
/** 手动添加的服务存成的插件名前缀。 */
const MANUAL_PREFIX = "mcp.";
const PREVIEW_TTL_MS = 30 * 60_000;
const MAX_PREVIEWS = 8;
/** 换下来的旧版本留多久:还开着的会话起的 MCP 服务可能还在读它们。 */
const KEEP_REPLACED_MS = 7 * 24 * 60 * 60_000;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface PluginsOptions {
  readonly db: Db;
  /** 插件的存放根目录(`<数据目录>/plugins`)。 */
  readonly root: string;
  /** 起 stdio 服务的启动脚本用哪个 Node(桌面版是 `ELECTRON_RUN_AS_NODE` 的 Electron)。 */
  readonly execPath?: string;
  readonly electron?: boolean;
}

/** 一个桥接令牌属于谁。 */
export interface HookSession {
  readonly threadId: string;
  readonly projectId: string | null;
  readonly agentId: string;
  readonly format: BridgeFormatId;
}

interface Pending {
  readonly id: string;
  readonly dir: string;
  readonly plugin: LoadedPlugin;
  readonly origin: PluginSource;
  readonly revision: string | undefined;
  readonly hash: string;
  readonly expiresAt: number;
}

const isManual = (row: Pick<PluginRow, "origin">): boolean => row.origin.kind === "manual";

/** 用户补的键值:名字合法、不重复;环境变量不能改 PLUGIN_ROOT / PLUGIN_DATA。 */
function checkPairs(
  env: ReadonlyArray<PluginKeyValue>,
  headers: ReadonlyArray<PluginKeyValue>,
): void {
  const seen = new Set<string>();
  for (const { name } of env) {
    if (!ENV_NAME.test(name) || name === "PLUGIN_ROOT" || name === "PLUGIN_DATA")
      throw new RpcError("invalid", `Not a usable environment variable name: ${name}`);
    if (seen.has(name))
      throw new RpcError("invalid", `Environment variable ${name} is listed twice.`);
    seen.add(name);
  }
  const problem = headersProblem(Object.fromEntries(headers.map((h) => [h.name, h.value])));
  if (problem !== null || new Set(headers.map((h) => h.name.toLowerCase())).size !== headers.length)
    throw new RpcError("invalid", `Invalid headers: ${problem ?? "a header is listed twice"}`);
}

export function createPlugins(options: PluginsOptions) {
  const { db } = options;
  const storeRoot = join(options.root, "store");
  const dataRoot = join(options.root, "data");
  const pendingRoot = join(options.root, "pending");
  const binRoot = join(options.root, "bin");
  const execPath = options.execPath ?? process.execPath;
  const electron = options.electron ?? process.versions.electron !== undefined;
  const previews = new Map<string, Pending>();
  /** 桥接的令牌(进程内,不落库;会话关闭、服务端重启就失效)。 */
  const hookTokens = new Map<string, HookSession>();
  let baseUrl: string | null = null;
  const codexTrust = createCodexTrust(join(options.root, "staged", "codex-hook-trust.json"));
  /** 已核对过内容的副本:目录 → 文件指纹。指纹没变就不用重新读内容。 */
  const verified = new Map<string, string>();
  const loaded = new Map<string, LoadedPlugin | null>();

  const storeDir = (name: string, hash: string) => join(storeRoot, name, hash);
  const dataDir = (name: string) => join(dataRoot, name);

  const loadStored = (row: PluginRow): LoadedPlugin | null => {
    const dir = storeDir(row.name, row.contentHash);
    if (!loaded.has(dir)) {
      const result = loadPlugin(dir, { manual: isManual(row) });
      loaded.set(dir, result.ok ? result.plugin : null);
    }
    return loaded.get(dir) ?? null;
  };

  /** 启动会话前核对副本没被改过;改过或不见了就停用并记下(只能防意外,agent 有 shell 时和用户同权限)。 */
  const verify = (row: PluginRow): boolean => {
    if (row.status !== "ok") return false;
    const dir = storeDir(row.name, row.contentHash);
    if (!existsSync(dir)) {
      setPluginStatus(db, row.name, "missing");
      console.warn(`plugin ${row.name}: its stored copy is missing; it is turned off`);
      return false;
    }
    const signature = treeSignature(dir);
    if (verified.get(dir) === signature) return true;
    if (hashTree(dir) === row.contentHash) {
      verified.set(dir, signature);
      return true;
    }
    setPluginStatus(db, row.name, "tampered");
    console.warn(`plugin ${row.name}: its files changed after install; it is turned off`);
    return false;
  };

  /** 这个项目里开着、副本核对过、读得出来的插件。 */
  const activePlugins = (projectId: string | null) =>
    listPluginRows(db).flatMap((row) => {
      if (!effectiveEnabled(row, projectId) || !verify(row)) return [];
      const plugin = loadStored(row);
      return plugin === null ? [] : [{ row, plugin }];
    });

  const effectiveEnabled = (row: PluginRow, projectId: string | null): boolean => {
    if (projectId !== null) {
      const override = listProjectOverrides(db, row.name).find(
        (item) => item.projectId === projectId,
      );
      if (override !== undefined) return override.enabled;
    }
    return row.enabled;
  };

  const baseName = (pluginName: string, manual: boolean, server: string): string =>
    manual ? server.replace(/[^A-Za-z0-9_]/g, "_") : deliveredServerName(pluginName, server);

  /** 一组插件的服务交给 agent 时的名字(按插件名、服务名排序后去重,同一组每次一样)。 */
  const deliveredNames = (
    plugins: ReadonlyArray<{ readonly row: PluginRow; readonly plugin: LoadedPlugin }>,
  ): Map<string, string> => {
    const entries = plugins.flatMap(({ row, plugin }) =>
      [...plugin.servers]
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((server) => ({
          key: `${row.name}\0${server.name}`,
          base: baseName(row.name, isManual(row), server.name),
        })),
    );
    const names = uniqueNames(entries.map((entry) => entry.base));
    return new Map(entries.map((entry, index) => [entry.key, names[index]!]));
  };

  const contentsOf = (
    plugin: LoadedPlugin,
    names: (server: string) => string,
    configs: ReadonlyMap<string, ServerConfigRow>,
  ): PluginContents => {
    const { manifest } = plugin;
    const servers: PluginServerInfo[] = plugin.servers.map((server) => {
      const config = configs.get(server.name);
      const common = {
        name: server.name,
        deliveredName: names(server.name),
        type: server.type,
        configuredEnv: (config?.env ?? []).map((pair) => pair.name),
        configuredHeaders: (config?.headers ?? []).map((pair) => pair.name),
      };
      return server.type === "stdio"
        ? {
            ...common,
            command: server.command,
            args: server.args,
            env: Object.keys(server.env),
            headers: [],
          }
        : { ...common, url: server.url, env: [], headers: Object.keys(server.headers) };
    });
    const author = manifest.author?.name ?? manifest.author?.email;
    return {
      name: manifest.name,
      title: pluginTitle(manifest),
      specVersion: manifest.specVersion,
      ...(manifest.version === undefined ? {} : { version: manifest.version }),
      ...(manifest.description === undefined ? {} : { description: manifest.description }),
      ...(author === undefined ? {} : { author }),
      ...(manifest.homepage === undefined ? {} : { homepage: manifest.homepage }),
      ...(manifest.repository === undefined ? {} : { repository: manifest.repository }),
      ...(manifest.license === undefined ? {} : { license: manifest.license }),
      servers,
      skills: plugin.skills,
      hooks: plugin.hooks,
      effects: pluginEffects(plugin),
      issues: plugin.issues,
    };
  };

  const infoOf = (row: PluginRow, names: ReadonlyMap<string, string>): PluginInfo => {
    const plugin = row.status === "missing" ? null : loadStored(row);
    const configs = listServerConfigs(db, row.name);
    const contents: PluginContents =
      plugin === null
        ? {
            name: row.name,
            title: row.name,
            specVersion: "",
            servers: [],
            skills: [],
            hooks: [],
            effects: [],
            issues: ["The stored copy of this plugin cannot be read. Install it again."],
          }
        : contentsOf(
            plugin,
            (server) =>
              names.get(`${row.name}\0${server}`) ?? baseName(row.name, isManual(row), server),
            configs,
          );
    return {
      ...contents,
      origin: row.origin,
      ...(row.revision === null ? {} : { revision: row.revision }),
      contentHash: row.contentHash,
      enabled: row.enabled,
      failClosed: row.failClosed,
      autoApprove: row.allowAutoApprove,
      projects: listProjectOverrides(db, row.name),
      status: row.status,
      installedAt: row.installedAt,
      updatedAt: row.updatedAt,
    };
  };

  const builtinInfo = (): PluginInfo => ({
    name: BUILTIN_PLUGIN,
    title: "zulv",
    specVersion: "",
    servers: [
      {
        name: BUILTIN_PLUGIN,
        deliveredName: BUILTIN_PLUGIN,
        type: "streamable-http",
        env: [],
        headers: [],
        configuredEnv: [],
        configuredHeaders: [],
      },
    ],
    skills: [],
    hooks: [],
    effects: [],
    issues: [],
    origin: { kind: "builtin" },
    contentHash: "",
    enabled: true,
    failClosed: false,
    autoApprove: false,
    projects: [],
    status: "ok",
    installedAt: "",
    updatedAt: "",
  });

  const requireRow = (name: string): PluginRow => {
    if (name === BUILTIN_PLUGIN) throw new RpcError("rejected", ref("plugin.builtin"));
    const row = getPluginRow(db, name);
    if (row === null) throw new RpcError("not_found", ref("plugin.notFound", { name }));
    return row;
  };

  const info = (name: string): PluginInfo => {
    const rows = listPluginRows(db);
    const row = rows.find((item) => item.name === name);
    if (row === undefined) throw new RpcError("not_found", ref("plugin.notFound", { name }));
    return infoOf(row, namesForList(rows));
  };

  /** 列表里显示的服务名:按全局开着的插件算(项目覆盖可能让某个项目里的名字不同)。 */
  const namesForList = (rows: ReadonlyArray<PluginRow>): Map<string, string> =>
    deliveredNames(
      rows.flatMap((row) => {
        if (!row.enabled || row.status !== "ok") return [];
        const plugin = loadStored(row);
        return plugin === null ? [] : [{ row, plugin }];
      }),
    );

  const dropPending = (pending: Pending) => {
    previews.delete(pending.id);
    rmSync(pending.dir, { recursive: true, force: true });
  };

  const sweepPreviews = () => {
    const now = Date.now();
    for (const pending of [...previews.values()])
      if (pending.expiresAt <= now) dropPending(pending);
    while (previews.size >= MAX_PREVIEWS) dropPending(previews.values().next().value!);
  };

  /** 换下来的旧版本记个时间,过了 `KEEP_REPLACED_MS` 由 `sweepStore` 删掉。 */
  const markReplaced = (name: string, hash: string) => {
    const dir = storeDir(name, hash);
    if (existsSync(dir)) writeFileSync(`${dir}.replaced`, nowIso());
  };

  /** 启动时清理:没装完的暂存、已经卸掉的插件、换下来够久的旧版本。 */
  const sweepStore = () => {
    rmSync(pendingRoot, { recursive: true, force: true });
    if (!existsSync(storeRoot)) return;
    const rows = new Map(listPluginRows(db).map((row) => [row.name, row]));
    for (const name of readdirSync(storeRoot)) {
      const row = rows.get(name);
      const base = join(storeRoot, name);
      if (row === undefined) {
        rmSync(base, { recursive: true, force: true });
        continue;
      }
      for (const entry of readdirSync(base)) {
        if (entry.endsWith(".replaced") || entry === row.contentHash) continue;
        const marker = join(base, `${entry}.replaced`);
        const replacedAt = existsSync(marker)
          ? Date.parse(readFileSync(marker, "utf8"))
          : Number.NaN;
        if (Number.isFinite(replacedAt) && Date.now() - replacedAt < KEEP_REPLACED_MS) continue;
        rmSync(join(base, entry), { recursive: true, force: true });
        rmSync(marker, { force: true });
      }
    }
  };

  /** 把暂存目录放进存放区(内容相同的版本已经在了就丢掉暂存),写数据库。 */
  const commit = (
    input: {
      readonly dir: string;
      readonly name: string;
      readonly hash: string;
      readonly origin: PluginOrigin;
      readonly revision: string | null;
    },
    then?: () => void,
  ): void => {
    const target = storeDir(input.name, input.hash);
    // 同样内容的版本已经在了就用它;它被改过(重新安装来修)就换成新的
    if (existsSync(target) && hashTree(target) === input.hash)
      rmSync(input.dir, { recursive: true, force: true });
    else {
      rmSync(target, { recursive: true, force: true });
      mkdirSync(join(storeRoot, input.name), { recursive: true });
      renameSync(input.dir, target);
    }
    verified.delete(target);
    loaded.delete(target);
    rmSync(`${target}.replaced`, { force: true });
    const previous = getPluginRow(db, input.name);
    tx(db, () => {
      upsertPluginRow(db, { ...input, contentHash: input.hash, now: nowIso() });
      then?.();
    });
    if (previous !== null && previous.contentHash !== input.hash)
      markReplaced(input.name, previous.contentHash);
    mkdirSync(dataDir(input.name), { recursive: true });
  };

  const sourceError = (error: unknown): never => {
    if (error instanceof PluginSourceError)
      throw new RpcError("invalid", ref("plugin.sourceFailed", { detail: error.message }));
    throw error;
  };

  async function preview(source: PluginSource): Promise<PluginPreview> {
    sweepPreviews();
    const id = randomUUID();
    const dir = join(pendingRoot, id);
    mkdirSync(pendingRoot, { recursive: true });
    let fetched;
    try {
      fetched = await fetchSource(source, dir);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      return sourceError(error);
    }
    const result = loadPlugin(dir);
    if (!result.ok) {
      rmSync(dir, { recursive: true, force: true });
      throw new RpcError("invalid", ref("plugin.invalid", { detail: result.error }));
    }
    const { plugin } = result;
    const name = plugin.manifest.name;
    const existing = getPluginRow(db, name);
    if (
      name === BUILTIN_PLUGIN ||
      name.startsWith(MANUAL_PREFIX) ||
      (existing !== null && isManual(existing))
    ) {
      rmSync(dir, { recursive: true, force: true });
      throw new RpcError("rejected", ref("plugin.nameTaken", { name }));
    }
    const hash = hashTree(dir);
    const pending: Pending = {
      id,
      dir,
      plugin,
      origin: fetched.origin,
      revision: fetched.revision,
      hash,
      expiresAt: Date.now() + PREVIEW_TTL_MS,
    };
    previews.set(id, pending);
    const old = existing === null ? null : loadStored(existing);
    const names = namesForList(listPluginRows(db).filter((row) => row.name !== name));
    const used = new Set(names.values());
    return {
      previewId: id,
      contents: contentsOf(
        plugin,
        (server) => uniqueNames([...used, deliveredServerName(name, server)]).at(-1)!,
        existing === null ? new Map() : listServerConfigs(db, name),
      ),
      origin: fetched.origin,
      ...(fetched.revision === undefined ? {} : { revision: fetched.revision }),
      contentHash: hash,
      replaces:
        existing === null
          ? null
          : {
              ...(old?.manifest.version === undefined ? {} : { version: old.manifest.version }),
              effectsChanged:
                old === null || effectsChanged(pluginEffects(old), pluginEffects(plugin)),
              sameContent: existing.contentHash === hash,
            },
    };
  }

  return {
    list(): PluginList {
      const rows = listPluginRows(db);
      for (const row of rows) verify(row);
      const fresh = listPluginRows(db);
      const names = namesForList(fresh);
      return { plugins: [builtinInfo(), ...fresh.map((row) => infoOf(row, names))] };
    },

    preview,

    /** 按记下的来源重新读一遍(更新)。 */
    previewUpdate(name: string): Promise<PluginPreview> {
      const row = requireRow(name);
      if (row.origin.kind === "manual" || row.origin.kind === "builtin")
        throw new RpcError("rejected", ref("plugin.notManual"));
      return preview(row.origin);
    },

    install(previewId: string): PluginInfo {
      const pending = previews.get(previewId);
      if (pending === undefined || pending.expiresAt <= Date.now())
        throw new RpcError("rejected", ref("plugin.previewExpired"));
      previews.delete(previewId);
      const name = pending.plugin.manifest.name;
      commit({
        dir: pending.dir,
        name,
        hash: pending.hash,
        origin: pending.origin,
        revision: pending.revision ?? null,
      });
      return info(name);
    },

    discardPreview(previewId: string): void {
      const pending = previews.get(previewId);
      if (pending !== undefined) dropPending(pending);
    },

    remove(name: string, deleteData: boolean): void {
      requireRow(name);
      deletePluginRows(db, name);
      rmSync(join(storeRoot, name), { recursive: true, force: true });
      if (deleteData) rmSync(dataDir(name), { recursive: true, force: true });
    },

    setEnabled(name: string, enabled: boolean): PluginInfo {
      requireRow(name);
      setPluginEnabled(db, name, enabled, nowIso());
      return info(name);
    },

    setFailClosed(name: string, failClosed: boolean): PluginInfo {
      requireRow(name);
      setPluginFailClosed(db, name, failClosed, nowIso());
      return info(name);
    },

    setAutoApprove(name: string, allow: boolean): PluginInfo {
      requireRow(name);
      setPluginAutoApprove(db, name, allow, nowIso());
      return info(name);
    },

    /** ws 服务器监听之后告诉它回环地址(桥接 POST 到 `<地址>/plugin-hooks`)。 */
    setBaseUrl(url: string | null): void {
      baseUrl = url;
    },

    /** 桥接的令牌 → 它属于哪个会话;无效是 null。 */
    resolveHookToken(token: string): HookSession | null {
      return hookTokens.get(token) ?? null;
    },

    /** 线程的 agent 会话结束了:它的桥接令牌作废。 */
    revokeThread(threadId: string): void {
      for (const [token, who] of hookTokens)
        if (who.threadId === threadId) hookTokens.delete(token);
    },

    /** 这个 Provider 预设的技能是不是按它自己的方式加载(这时不给它 `skill` 工具)。 */
    nativeSkills(preset: string, command: ReadonlyArray<string> = []): boolean {
      return deliveryFor(preset, command)?.nativeSkills === true;
    },

    /**
     * 开会话时按 agent 投递技能和工具 hooks(`deliver.ts`);没有要投的是 undefined。
     * `toolHooks`:有没有 PreToolUse / PostToolUse 处理器(由 hook 编排那边判断)。
     */
    async sessionExtras(input: {
      readonly threadId: string;
      readonly projectId: string | null;
      readonly agentId: string;
      readonly preset: string;
      /** 启动命令(认 Qoder 的命令行实例用)。 */
      readonly command?: ReadonlyArray<string>;
      readonly toolHooks: boolean;
      /** 这个 agent 的启动命令(Codex 问信任哈希用);不给就没有 Codex 的 hooks。 */
      readonly launch?: () => CodexLaunch | null;
      /** agent 自己报的版本(opencode 1.x / 2.x 的格式不同)。 */
      readonly version?: string | null;
    }): Promise<SessionExtras | undefined> {
      const delivery = deliveryFor(input.preset, input.command ?? []);
      if (delivery === undefined) return undefined;
      const active = activePlugins(input.projectId);
      if (active.length === 0) return undefined;
      const toolHooks = input.toolHooks && delivery.format !== undefined && baseUrl !== null;
      const bridge = writeBridge(binRoot);
      return delivery.extras({
        plugins: active.map(({ row, plugin }) => ({
          name: row.name,
          hash: row.contentHash,
          plugin,
        })),
        toolHooks,
        hookEnv: () => {
          const token = randomBytes(32).toString("hex");
          hookTokens.set(token, {
            threadId: input.threadId,
            projectId: input.projectId,
            agentId: input.agentId,
            format: delivery.format!,
          });
          return {
            [HOOK_URL_ENV]: `${baseUrl}/plugin-hooks`,
            [HOOK_TOKEN_ENV]: token,
            ...(electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
          };
        },
        bridgeCommand: `${shellQuote(execPath)} ${shellQuote(bridge)}`,
        execPath,
        bridgeScript: bridge,
        piExtension: () => writePiHookExtension(binRoot),
        opencodePlugin: () => writeOpencodePlugin(binRoot),
        deepseekPlugin: () => writeDeepseekPlugin(binRoot),
        version: input.version ?? null,
        stagedRoot: join(options.root, "staged"),
        launch: input.launch ?? (() => null),
        codexTrust,
      });
    },

    hookRuns(name: string): PluginHookRun[] {
      requireRow(name);
      return listHookRuns(db, name).map(({ plugin: _plugin, ...run }) => run);
    },

    /** 记一次 hook 调用;记不下(关服务时库已关)不要紧。 */
    recordHookRun(run: HookRunRow): void {
      try {
        recordHookRun(db, run);
      } catch {
        // 只是记录
      }
    },

    /** 这个项目里开着的插件对某个事件的处理器(按插件名排序),带上插件根、数据目录和"失败即拒绝"。 */
    hooksFor(
      projectId: string | null,
      event: HookEvent,
    ): Array<
      HookInvocation & { readonly failClosed: boolean; readonly allowAutoApprove: boolean }
    > {
      return activePlugins(projectId).flatMap(({ row, plugin }) => {
        const handlers = plugin.hooks.filter((hook) => hook.event === event);
        if (handlers.length === 0) return [];
        const data = dataDir(row.name);
        mkdirSync(data, { recursive: true });
        return handlers.map((hook) => ({
          plugin: row.name,
          root: plugin.root,
          data,
          command: hook.command,
          args: hook.args,
          failClosed: row.failClosed,
          allowAutoApprove: row.allowAutoApprove,
        }));
      });
    },

    setProject(name: string, projectId: string, enabled: boolean | null): PluginInfo {
      requireRow(name);
      setProjectOverride(db, name, projectId, enabled);
      return info(name);
    },

    getServerConfig(name: string, server: string): PluginServerConfig {
      const row = requireRow(name);
      if (loadStored(row)?.servers.some((item) => item.name === server) !== true)
        throw new RpcError("not_found", ref("plugin.unknownServer", { server }));
      return getServerConfig(db, name, server);
    },

    setServerConfig(
      name: string,
      server: string,
      env: ReadonlyArray<PluginKeyValue>,
      headers: ReadonlyArray<PluginKeyValue>,
    ): PluginInfo {
      const row = requireRow(name);
      const target = loadStored(row)?.servers.find((item) => item.name === server);
      if (target === undefined)
        throw new RpcError("not_found", ref("plugin.unknownServer", { server }));
      checkPairs(env, headers);
      // stdio 没有请求头,远程服务没有环境变量
      putServerConfig(db, name, server, {
        env: target.type === "stdio" ? env : [],
        headers: target.type === "stdio" ? [] : headers,
      });
      return info(name);
    },

    /** 手动添加或修改一个 MCP 服务:存成只含 `mcp.json` 的本地插件,只有一条投递路径。 */
    saveManual(input: {
      readonly name?: string;
      readonly serverName: string;
      readonly server: ManualMcpServer;
      readonly env: ReadonlyArray<PluginKeyValue>;
      readonly headers: ReadonlyArray<PluginKeyValue>;
    }): PluginInfo {
      if (!MANUAL_SERVER_NAME.test(input.serverName))
        throw new RpcError("invalid", "Use 1-32 letters, digits, '-' or '_' for the server name.");
      checkPairs(input.env, input.headers);
      const existing = input.name === undefined ? null : requireRow(input.name);
      if (existing !== null && !isManual(existing))
        throw new RpcError("rejected", ref("plugin.notManual"));
      const slug = input.serverName
        .toLowerCase()
        .replace(/_/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "");
      const name = existing?.name ?? `${MANUAL_PREFIX}${slug === "" ? "server" : slug}`;
      const wanted = input.serverName.toLowerCase();
      const clash =
        wanted === BUILTIN_PLUGIN ||
        (existing === null && getPluginRow(db, name) !== null) ||
        listPluginRows(db).some(
          (row) =>
            row.name !== name &&
            isManual(row) &&
            loadStored(row)?.servers.some((server) => server.name.toLowerCase() === wanted) ===
              true,
        );
      if (clash)
        throw new RpcError("rejected", ref("plugin.nameTaken", { name: input.serverName }));
      const dir = join(pendingRoot, randomUUID());
      mkdirSync(dir, { recursive: true });
      const server: Record<string, unknown> =
        input.server.type === "stdio"
          ? { type: "stdio", command: input.server.command.trim(), args: input.server.args }
          : { type: input.server.type, url: input.server.url.trim() };
      writeFileSync(
        join(dir, "plugin.json"),
        `${JSON.stringify({ $schema: schemaUrl("1.1.0", "plugin"), name, displayName: input.serverName }, null, 2)}\n`,
      );
      writeFileSync(
        join(dir, "mcp.json"),
        `${JSON.stringify({ $schema: schemaUrl("1.1.0", "mcp"), mcpServers: { [input.serverName]: server } }, null, 2)}\n`,
      );
      const result = loadPlugin(dir, { manual: true });
      const problem = !result.ok
        ? result.error
        : result.plugin.servers.length !== 1
          ? (result.plugin.issues[0] ?? "The server configuration is invalid.")
          : null;
      if (problem !== null) {
        rmSync(dir, { recursive: true, force: true });
        throw new RpcError("invalid", ref("plugin.invalid", { detail: problem }));
      }
      commit({ dir, name, hash: hashTree(dir), origin: { kind: "manual" }, revision: null }, () => {
        deleteServerConfigs(db, name);
        putServerConfig(db, name, input.serverName, {
          env: input.server.type === "stdio" ? input.env : [],
          headers: input.server.type === "stdio" ? [] : input.headers,
        });
      });
      return info(name);
    },

    /**
     * 这个项目里开着的插件的 MCP 服务,翻成交给 agent 的配置。每次开 agent 会话时调用:
     * 先核对副本没被改过。stdio 的经 zulv 的启动脚本起(切目录、设 PLUGIN_ROOT / PLUGIN_DATA)。
     */
    serversFor(projectId: string | null): McpServerConfig[] {
      const active = activePlugins(projectId).filter(({ plugin }) => plugin.servers.length > 0);
      if (active.length === 0) return [];
      const names = deliveredNames(active);
      const launcher = writeLauncher(binRoot);
      return active.flatMap(({ row, plugin }) => {
        const configs = listServerConfigs(db, row.name);
        const root = plugin.root;
        const data = dataDir(row.name);
        mkdirSync(data, { recursive: true });
        return plugin.servers.map((server) =>
          toConfig(server, names.get(`${row.name}\0${server.name}`)!, configs.get(server.name), {
            root,
            data,
            launcher,
            execPath,
            electron,
          }),
        );
      });
    },

    /** 这个项目里开着的插件带的技能(`skill` 工具用),按插件名、技能名排序。 */
    skillsFor(projectId: string | null): SkillEntry[] {
      return activePlugins(projectId).flatMap(({ row, plugin }) =>
        [...plugin.skills]
          .sort((a, b) => (a.name < b.name ? -1 : 1))
          .map((skill) => ({
            id: `${row.name}:${skill.name}`,
            plugin: row.name,
            name: skill.name,
            description: skill.description,
            dir: join(plugin.root, "skills", skill.name),
          })),
      );
    },

    readSkill(entry: SkillEntry): string | null {
      try {
        return readFileSync(join(entry.dir, "SKILL.md"), "utf8");
      } catch {
        return null;
      }
    },

    /** 启动时清理暂存和旧版本。 */
    sweep(): void {
      try {
        sweepStore();
      } catch (error) {
        console.warn("plugin store cleanup failed", error);
      }
    },

    close(): void {
      for (const pending of [...previews.values()]) dropPending(pending);
    },
  };
}

export type Plugins = ReturnType<typeof createPlugins>;

/** 一个服务交给 agent 的配置。导出给测试。 */
export function toConfig(
  server: PluginMcpServer,
  name: string,
  config: ServerConfigRow | undefined,
  context: {
    readonly root: string;
    readonly data: string;
    readonly launcher: string;
    readonly execPath: string;
    readonly electron: boolean;
  },
): McpServerConfig {
  if (server.type !== "stdio") {
    // 用户补的请求头优先(名字不分大小写)
    const user = config?.headers ?? [];
    const overridden = new Set(user.map((header) => header.name.toLowerCase()));
    return {
      type: server.type === "sse" ? "sse" : "http",
      name,
      url: server.url,
      headers: [
        ...Object.entries(server.headers)
          .filter(([key]) => !overridden.has(key.toLowerCase()))
          .map(([key, value]) => ({ name: key, value })),
        ...user,
      ],
    };
  }
  const values = { root: context.root, data: context.data };
  const expand = (text: string) => expandPlaceholders(text, values);
  const command = server.command.startsWith("./")
    ? join(context.root, server.command)
    : server.command;
  const cwd =
    server.cwd === undefined
      ? context.root
      : server.cwd.startsWith("./")
        ? join(context.root, server.cwd)
        : expand(server.cwd);
  const spec = launchSpec(command, server.args.map(expand));
  const userEnv = config?.env ?? [];
  const plan: LaunchPlan = {
    command: spec.command,
    args: spec.args,
    ...(spec.shell === true ? { shell: true } : {}),
    cwd,
    ...(isInside(context.data, cwd) && !existsSyncSafe(cwd) ? { mkdir: true } : {}),
    env: Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, expand(value)])),
    userEnv: userEnv.map((pair) => pair.name),
    root: context.root,
    data: context.data,
    label: name,
  };
  return {
    type: "stdio",
    name,
    command: context.execPath,
    args: [context.launcher, encodeLaunchPlan(plan)],
    env: [...(context.electron ? [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }] : []), ...userEnv],
  };
}

const existsSyncSafe = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
