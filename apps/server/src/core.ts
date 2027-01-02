import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isCompactRun, type AgentModelState, type SlashCommand } from "@zulv/contracts";
import { createAttachmentStore } from "./threads/attachments.ts";
import { createStorage, type StorageOptions } from "./storage/storage.ts";
import { createAgentAuth } from "./agents/agentAuth.ts";
import { createAgentQuotas } from "./agents/agentQuotas.ts";
import { createKiroAccounts } from "./agents/kiroAccounts.ts";
import { createAgentVersions } from "./agents/agentVersions.ts";
import { saveFetchedModels } from "./agents/agentModels.ts";
import { modelForContext } from "./agents/contextVariants.ts";
import { startAgentHealth, type AgentHealthOptions } from "./agents/agentHealth.ts";
import { startAutoSettle } from "./threads/autoSettle.ts";
import { startWorktreeCleanup } from "./workspace/worktreeCleanup.ts";
import { createBus } from "./orchestration/bus.ts";
import { createCheckpointService } from "./workspace/checkpoint.ts";
import {
  getAutoCompactPercent,
  getBrowserAgent,
  getKeepAwake,
  getResponseStreaming,
} from "./persistence/settings.ts";
import { openDatabase, type Db } from "./persistence/db.ts";
import {
  createExecutors,
  clearSteering,
  createFailureHandler,
  type CheckpointService,
} from "./orchestration/executors.ts";
import { pruneEvents } from "./orchestration/eventLog.ts";
import { messageText, ref } from "./messages.ts";
import { reconcileAfterRestart } from "./orchestration/outbox.ts";
import type { AgentRegistry } from "./agents/agents.ts";
import { createIngestor } from "./provider/ingestor.ts";
import { createSessions } from "./provider/sessions.ts";
import { loadModelBook, type ModelBook } from "./models/index.ts";
import { createContextInspector, createUsage } from "./usage/index.ts";
import {
  getSlashCommands,
  isSlashCommandsFresh,
  saveSlashCommands,
} from "./provider/slashCommands.ts";
import { getProject } from "./workspace/projects.ts";
import { getThread, listActiveRuns, listSteeringRuns } from "./orchestration/projection.ts";
import { createMcp } from "./api/mcp.ts";
import { createPlugins } from "./plugins/index.ts";
import { createHookEvents } from "./plugins/hookEvents.ts";
import { continuationPrompt } from "@zulv/plugins";
import type { AfterTurn } from "./provider/ingestor.ts";
import { createSink } from "./orchestration/sink.ts";
import type { TitleGenerator } from "./threads/threadTitle.ts";
import { createTerminals, type TerminalsOptions } from "./workspace/terminals.ts";
import { createPortWatcher } from "./browser/ports.ts";
import { createAgentProcesses } from "./provider/agentProcesses.ts";
import { createBrowserHosts } from "./browser/hosts.ts";
import { createPreviewForwarder, parsePortRange } from "./browser/forward.ts";
import { createEditors, type EditorsOptions } from "./workspace/editors.ts";
import { createWorkspaceFileSearch } from "./workspace/fileSearch.ts";
import { startWorker } from "./orchestration/worker.ts";
import { startKeepAwake, type KeepAwakeHold } from "./workspace/keepAwake.ts";

export interface CoreOptions {
  readonly dbPath: string;
  /** 模型库(价格、能力);不传就读随客户端带的快照(不联网)。 */
  readonly models?: ModelBook;
  /** agent 注册表;用打开的数据库构造(自定义 agent 存在库里)。 */
  readonly agents: (db: Db) => AgentRegistry;
  readonly checkpoints?: CheckpointService;
  readonly flushMs?: number;
  readonly interruptWatchdogMs?: number;
  readonly retryBaseMs?: number;
  readonly diffLimitBytes?: number;
  /** 线程 worktree 的存放根目录。 */
  readonly worktreeRoot?: string;
  /** "无项目"线程的工作目录根(scratch 项目的根目录)。 */
  readonly scratchRoot?: string;
  /** 附件(图片和文件)本体的存放目录;文件类附件的绝对路径会写进 prompt 给 agent 读。 */
  readonly attachmentsRoot?: string;
  /** 插件的存放根目录(副本、数据、启动脚本)。 */
  readonly pluginsRoot?: string;
  /** 插件 hook 的超时(默认 60 秒);测试里调短。 */
  readonly hookTimeoutMs?: number;
  readonly terminals?: TerminalsOptions;
  /** "在编辑器中打开":测试里替换掉真正的探测和启动。 */
  readonly editors?: EditorsOptions;
  /** 事件表保留的序号窗口;更早的事件被裁剪(投影才是事实来源)。 */
  readonly keepEvents?: number;
  /** 自动收纳的扫描间隔;默认 10 分钟。 */
  readonly autoSettleIntervalMs?: number;
  /** 保留的 worktree 自动清理的扫描间隔;默认 1 小时。 */
  readonly worktreeCleanupIntervalMs?: number;
  /**
   * 起标题的生成器(默认用线程自己的 agent 开一次性会话,见 `createTitleGenerator`)。
   * 不传就不自动起标题(第一条消息后标题保持原样),测试默认不碰外部命令;手动"重新生成标题"也不会换。
   */
  readonly titleGenerator?: (agents: AgentRegistry) => TitleGenerator;
  /** 第一条消息的标题:先等 agent 自己推标题多久(毫秒);默认 10 秒,测试里设 0。 */
  readonly titleAgentGraceMs?: number;
  /** 后台检查 Provider 状态(会 spawn 进程)。不传就不检查,测试默认不碰外部命令。 */
  readonly agentHealth?: Omit<AgentHealthOptions, "agents">;
  /** 存储占用分析和清理要知道的目录;不传就没有这个功能(测试默认不扫磁盘)。 */
  readonly storage?: Pick<StorageOptions, "home" | "logDir" | "desktop"> & {
    readonly profilesDir: string;
    readonly sessionsDir: string;
  };
  /** 有回合在跑时阻止电脑闲置睡眠用的手段(macOS 是 `caffeinateHold`)。不传就不管,测试默认不碰外部命令。 */
  readonly keepAwake?: KeepAwakeHold;
}

const RESTART_REF = ref("run.restarted");
export const RESTART_MESSAGE = messageText(RESTART_REF);

/** 组装服务端主链路(不含 WebSocket)。启动时先对账,再起 worker。 */
export function startCore(options: CoreOptions) {
  const db = openDatabase(options.dbPath);
  const models = options.models ?? loadModelBook();
  const bus = createBus();
  const agents = options.agents(db);
  const worktreeRoot = options.worktreeRoot ?? join(tmpdir(), "zulv-worktrees");
  const scratchRoot = options.scratchRoot ?? join(tmpdir(), "zulv-scratch");
  const attachments = createAttachmentStore({
    db,
    root: options.attachmentsRoot ?? join(tmpdir(), "zulv-attachments"),
  });
  attachments.sweepOrphans();
  const sink = createSink(db, bus, {
    worktreeRoot,
    agents,
    attachments,
    imageInput: (agentId, modelId) => agents.imageInput(agentId, modelId),
    autoTitle: options.titleGenerator !== undefined,
  });
  const titles = options.titleGenerator?.(agents);
  const terminals = createTerminals(options.terminals);
  const editors = createEditors(options.editors);
  const files = createWorkspaceFileSearch();
  const checkpoints = createCheckpointService({
    db,
    sink,
    ...(options.diffLimitBytes === undefined ? {} : { diffLimitBytes: options.diffLimitBytes }),
  });
  const ingestor = createIngestor({
    db,
    sink,
    attachments,
    streaming: () => getResponseStreaming(db),
    autoCompactPercent: () => getAutoCompactPercent(db),
    refineTitle: options.titleGenerator !== undefined,
    contextWindowOf: (agentId, modelId) => agents.contextWindow(agentId, modelId),
    captureBaseline: (input) => (options.checkpoints ?? checkpoints).captureBaseline(input),
    // 插件的 Stop hook:用户或续轮的回合正常结束后跑,要续轮就接着开下一个 run
    afterTurn: (threadId, run, agentId) => {
      if (isCompactRun(run) || run.origin === "agent") return null;
      const thread = getThread(db, threadId);
      if (thread === null || !hookEvents.hasStopHooks(thread.projectId)) return null;
      return hookEvents
        .stop(
          run.id,
          {
            projectId: thread.projectId,
            threadId,
            agentId: agentId ?? thread.agentId ?? agents.defaultId(),
            sessionId: sessions.get(threadId)?.nativeSessionId ?? threadId,
            cwd: thread.cwd,
          },
          run.origin === "hook",
        )
        .then((outcome): AfterTurn => {
          if (outcome.kind !== "continue") return { kind: "none" };
          const names = [...new Set(outcome.reasons.map((item) => item.plugin))];
          return {
            kind: "continue",
            prompt: continuationPrompt(outcome.reasons),
            message: ref("plugin.stopContinued", {
              plugins: names.join(", "),
              reasons: outcome.reasons.map((item) => `- ${item.reason.trim()}`).join("\n"),
            }),
            depth: (run.hookDepth ?? 0) + 1,
          };
        });
    },
    ...(options.flushMs === undefined ? {} : { flushMs: options.flushMs }),
  });
  // 内置浏览器的"检测到的服务":线程的终端和 agent 起的进程在监听的端口(有订阅时才查)
  const ports = createPortWatcher({
    terminals: (threadId) => terminals.live(threadId),
    agentPid: (threadId) => sessions.get(threadId)?.pid?.() ?? null,
  });
  // 对话详情卡片里"agent 启动的进程"
  const agentProcesses = createAgentProcesses({
    agentPid: (threadId) => sessions.get(threadId)?.pid?.() ?? null,
  });

  // agent 控制内置浏览器:命令交给声明了宿主身份的桌面版页面执行
  const browserHosts = createBrowserHosts();
  // 网页版内置浏览器的端口转发(监听地址等 ws 服务器起来后设)
  const previews = createPreviewForwarder({
    ports: parsePortRange(process.env.ZULV_PREVIEW_PORTS),
  });
  // 没给存放目录(测试)就用一个这次专用的临时目录(装插件时才建),也不做启动清理:
  // 共用的目录会被别的数据库的清理当成"已卸掉的插件"删掉
  const plugins = createPlugins({
    db,
    root: options.pluginsRoot ?? join(tmpdir(), `zulv-plugins-${process.pid}-${randomUUID()}`),
  });
  if (options.pluginsRoot !== undefined) plugins.sweep();
  const hookEvents = createHookEvents({
    plugins,
    ...(options.hookTimeoutMs === undefined ? {} : { timeoutMs: options.hookTimeoutMs }),
  });
  const mcp = createMcp({
    db,
    sink,
    agents,
    checkpoints,
    browser: { hosts: browserHosts, ports, policy: () => getBrowserAgent(db) },
    // 按 agent 自己的方式加载技能的(Claude 等),不再给它 skill 工具
    skills: {
      list: (projectId, threadId) => {
        const thread = threadId === undefined ? null : getThread(db, threadId);
        const def =
          thread === null ? undefined : agents.get(thread.agentId ?? agents.defaultId())?.agent;
        if (def !== undefined && plugins.nativeSkills(def.base ?? def.id, def.command)) return [];
        return plugins.skillsFor(projectId);
      },
      read: (skill) => plugins.readSkill(skill),
    },
  });
  const usage = createUsage(db, models.resolvePricing);
  const sessions = createSessions({
    db,
    agents,
    ingestor,
    mcp,
    plugins: {
      serversFor: (projectId) => plugins.serversFor(projectId),
      extrasFor: (threadId, projectId, agentId) => {
        const def = agents.get(agentId)?.agent;
        return def === undefined
          ? Promise.resolve(undefined)
          : plugins.sessionExtras({
              threadId,
              projectId,
              agentId,
              preset: def.base ?? def.id,
              command: def.command,
              toolHooks: hookEvents.hasToolHooks(projectId),
              launch: () => agents.launchSpec(agentId),
              version: agents.list().agents.find((agent) => agent.id === agentId)?.version ?? null,
            });
      },
      revokeThread: (threadId) => plugins.revokeThread(threadId),
    },
    usage,
    ...(options.interruptWatchdogMs === undefined
      ? {}
      : { interruptWatchdogMs: options.interruptWatchdogMs }),
  });

  const contextInspector = createContextInspector({
    db,
    session: (threadId) => sessions.get(threadId),
    agentOf: (threadId) => getThread(db, threadId)?.agentId ?? agents.defaultId(),
  });

  // 启动对账:依赖已死子进程的副作用作废,可重做的放回队列,没结束的 run 明确标成已中断。
  reconcileAfterRestart(db);
  for (const run of listActiveRuns(db))
    ingestor.finishRun(run.threadId, run.id, "interrupted", RESTART_REF);
  // 没等到结果的插话:留在队列里照常排队
  for (const run of listSteeringRuns(db)) clearSteering(sink, db, run.threadId, run.id);
  pruneEvents(db, options.keepEvents ?? 5000);

  const executors = createExecutors({
    terminals,
    previews,
    worktreeRoot,
    db,
    sink,
    sessions,
    ingestor,
    agents,
    attachments,
    imageInput: (agentId, modelId) => agents.imageInput(agentId, modelId),
    modelFor: (agentId, modelId, contextWindow) => {
      const state = agents.modelState(agentId);
      return modelForContext(
        [...(state.fetched?.models ?? []), ...state.custom],
        modelId,
        contextWindow,
      );
    },
    titles,
    ...(options.titleAgentGraceMs === undefined
      ? {}
      : { titleAgentGraceMs: options.titleAgentGraceMs }),
    checkpoints: options.checkpoints ?? checkpoints,
    runMetrics: usage.metrics,
    hooks: hookEvents,
  });
  const worker = startWorker(db, bus, executors, {
    onPermanentFailure: createFailureHandler(ingestor, sink, db),
    ...(options.retryBaseMs === undefined ? {} : { retryBaseMs: options.retryBaseMs }),
  });
  worker.wake();
  const stopWorktreeCleanup = startWorktreeCleanup(
    db,
    worktreeRoot,
    options.worktreeCleanupIntervalMs,
  );
  const stopAutoSettle = startAutoSettle(
    db,
    sink,
    (threadId) => terminals.hasLive(threadId),
    options.autoSettleIntervalMs,
  );

  const keepAwake =
    options.keepAwake === undefined
      ? { refresh: () => {}, stop: () => {} }
      : startKeepAwake({
          activeRuns: () => listActiveRuns(db),
          bus,
          enabled: () => getKeepAwake(db),
          hold: options.keepAwake,
        });

  const stopAgentHealth =
    options.agentHealth === undefined
      ? () => {}
      : startAgentHealth({ agents, ...options.agentHealth });

  /** 开一个临时会话再关掉,确认 agent 能真的起来(spawn、握手)。会 spawn 进程,只在用户明确点"测试"时用。 */
  async function probeAgent(
    agentId: string,
    timeoutMs = 15_000,
  ): Promise<{ ok: boolean; ms: number; error: string | null }> {
    const started = Date.now();
    const resolved = agents.get(agentId);
    if (resolved === null) return { ok: false, ms: 0, error: "Unknown agent." };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const session = await Promise.race([
        resolved.adapter.openSession({ threadId: "probe", cwd: tmpdir() }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      await session.close();
      return { ok: true, ms: Date.now() - started, error: null };
    } catch (error) {
      return {
        ok: false,
        ms: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  const agentAuth = createAgentAuth({ agents });
  const quotas = createAgentQuotas({ agents });
  const kiroAccounts = createKiroAccounts({ agents });
  const agentVersions = createAgentVersions({ agents });

  const modelFetches = new Map<string, Promise<AgentModelState>>();

  /**
   * 手动读取 agent 的模型清单并存下来(开临时会话,会 spawn 进程)。同一个 agent 同一时刻只读一次;
   * 读不出来就抛错,已存的清单和用户挑的那部分都不动。
   */
  function fetchAgentModels(agentId: string): Promise<AgentModelState> {
    const resolved = agents.get(agentId);
    if (resolved === null) return Promise.reject(new Error("Unknown agent."));
    let fetching = modelFetches.get(agentId);
    if (fetching === undefined) {
      fetching = Promise.all([
        resolved.adapter.listModels({ cwd: tmpdir() }),
        // 顺带问 agent 这个账号下哪些模型免费以及参考单价(问不出来不影响读取模型)
        agents.modelCosts(agentId).catch(() => null),
        agents.modelAllowances(agentId).catch(() => null),
      ])
        .then(([catalog, costs, allowances]) => {
          saveFetchedModels(
            db,
            agentId,
            catalog,
            costs?.free ?? null,
            allowances,
            costs?.pricing ?? null,
          );
          return agents.modelState(agentId);
        })
        .finally(() => modelFetches.delete(agentId));
      modelFetches.set(agentId, fetching);
    }
    return fetching;
  }

  const commandProbes = new Map<string, Promise<SlashCommand[]>>();

  /**
   * 输入框 `/` 列表里 agent 的命令:线程开着的会话用的就是这个 agent 时
   * 用它报的;否则用 5 分钟内记下的;再不然开临时会话在项目目录里读一次(同一个 agent + 项目同时只读一次)。
   * 读不出来就退回上次记下的,都没有是空列表。
   */
  async function listSlashCommands(input: {
    readonly agentId: string;
    readonly projectId: string;
    readonly threadId?: string;
  }): Promise<SlashCommand[]> {
    const { agentId, projectId, threadId } = input;
    const live = threadId === undefined ? null : sessions.liveCommands(threadId, agentId);
    if (live !== null) return live;
    const saved = getSlashCommands(db, agentId, projectId);
    if (saved !== null && isSlashCommandsFresh(saved.checkedAt)) return saved.commands;
    const adapter = agents.get(agentId)?.adapter;
    if (adapter?.listCommands === undefined || !agents.isEnabled(agentId))
      return saved?.commands ?? [];
    const key = `${agentId}\0${projectId}`;
    let probing = commandProbes.get(key);
    if (probing === undefined) {
      const listCommands = adapter.listCommands.bind(adapter);
      probing = (async () => {
        // 还没开过的"无项目"不在项目表里:用 scratch 根目录(只建它,不替用户重建被删掉的项目目录)
        const project = getProject(db, projectId);
        if (project === null) mkdirSync(scratchRoot, { recursive: true });
        const cwd = project?.rootPath ?? scratchRoot;
        saveSlashCommands(db, agentId, projectId, await listCommands({ cwd }));
        return getSlashCommands(db, agentId, projectId)?.commands ?? [];
      })()
        .catch(() => saved?.commands ?? [])
        .finally(() => commandProbes.delete(key));
      commandProbes.set(key, probing);
    }
    return probing;
  }

  const storage =
    options.storage === undefined
      ? null
      : createStorage({
          db,
          dbPath: options.dbPath,
          home: options.storage.home,
          logDir: options.storage.logDir,
          ...(options.storage.desktop === undefined ? {} : { desktop: options.storage.desktop }),
          dirs: {
            worktrees: worktreeRoot,
            profiles: options.storage.profilesDir,
            attachments: options.attachmentsRoot ?? join(options.storage.home, "attachments"),
            sessions: options.storage.sessionsDir,
            scratch: scratchRoot,
            plugins: options.pluginsRoot ?? join(options.storage.home, "plugins"),
          },
          toolInstalls: () => agents.toolInstalls(),
        });

  let closed = false;
  return {
    db,
    storage,
    bus,
    sink,
    attachments,
    scratchRoot,
    worktreeRoot,
    agents,
    agentAuth,
    quotas,
    kiroAccounts,
    usage,
    contextInspector,
    agentVersions,
    probeAgent,
    fetchAgentModels,
    listSlashCommands,
    mcp,
    plugins,
    hookEvents,
    terminals,
    ports,
    agentProcesses,
    browserHosts,
    previews,
    editors,
    files,
    ingestor,
    sessions,
    worker,
    checkpoints,
    titles,
    keepAwake,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      keepAwake.stop();
      stopAgentHealth();
      stopAutoSettle();
      stopWorktreeCleanup();
      terminals.closeAll();
      ports.close();
      previews.closeAll();
      agentAuth.closeAll();
      plugins.close();
      await sessions.closeAll();
      await worker.stop();
      ingestor.dispose();
      db.close();
    },
  };
}

export type Core = ReturnType<typeof startCore>;
