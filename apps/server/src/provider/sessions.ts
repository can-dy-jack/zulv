import type { Db } from "../persistence/db.ts";
import { getThread } from "../orchestration/projection.ts";
import {
  clearPendingBranch,
  clearRunAnchors,
  deleteProviderSession,
  getPendingBranch,
  getProviderSession,
  getSyncedRunOrdinal,
  markSessionSynced,
  putBranchedSession,
  putProviderSession,
  setRunAnchor,
} from "./providerSessions.ts";
import type { Ingestor } from "./ingestor.ts";
import type { CreditSession, TurnCreditsEvent } from "../usage/credits.ts";
import { creditProviderOf } from "../usage/creditRates.ts";
import type { TurnUsageEvent } from "../usage/recorder.ts";
import type { RunMetrics } from "../usage/runMetrics.ts";
import { normalizeSlashCommands, saveSlashCommands } from "./slashCommands.ts";
import type { SlashCommand } from "@zulv/contracts";
import type {
  McpServerConfig,
  McpTransports,
  ProviderSession,
  SessionExtras,
  SlashCommandInfo,
} from "@zulv/provider-core/server/adapter";
import { learnModelCapabilities } from "../agents/agentModels.ts";
import type { AgentResolver } from "../agents/agents.ts";

/** 线程用的 agent 已经被删除(或 id 不认识)。 */
export class AgentMissingError extends Error {
  override readonly name = "AgentMissingError";
  readonly agentId: string;
  constructor(agentId: string) {
    super(`Unknown agent: ${agentId}`);
    this.agentId = agentId;
  }
}

/** 线程用的 agent 在设置里被关掉了。 */
export class AgentDisabledError extends Error {
  override readonly name = "AgentDisabledError";
  readonly agentId: string;
  constructor(agentId: string) {
    super(`The provider is turned off: ${agentId}`);
    this.agentId = agentId;
  }
}

export interface SessionsOptions {
  readonly db: Db;
  /** 给 agent 接上 ADE 自己的 MCP 服务;没有就不接。 */
  readonly mcp?: {
    serversFor(threadId: string, projectId: string): McpServerConfig[];
    revokeThread(threadId: string): void;
  };
  /** 插件带的 MCP 服务(按项目的启用范围);不传就没有。每开一个会话读一次,改动从下个会话起生效。 */
  readonly plugins?: {
    serversFor(projectId: string | null): McpServerConfig[];
    /** 按 agent 投递的技能和工具 hooks(`plugins/deliver.ts`);没有就是 undefined。 */
    extrasFor?(
      threadId: string,
      projectId: string | null,
      agentId: string,
    ): Promise<SessionExtras | undefined>;
    /** 会话结束:桥接令牌作废。 */
    revokeThread?(threadId: string): void;
  };
  readonly agents: AgentResolver;
  readonly ingestor: Ingestor;
  /** 用量统计:agent 上报一个回合的 token 时交给它记;不传就不记(测试)。 */
  readonly usage?: {
    record(threadId: string, agentId: string, event: TurnUsageEvent): void;
    /** agent 报一个回合用掉的点数(`turn.credits`)时交给它记;`session` 给会话累计口径做差用。 */
    credits?(
      threadId: string,
      agentId: string,
      provider: string,
      event: TurnCreditsEvent,
      session?: CreditSession,
    ): void;
    /** 回合用时和自报金额(`usage/runMetrics.ts`):事件旁路转给它。 */
    readonly metrics?: Pick<RunMetrics, "sessionOpened" | "begin" | "event">;
  };
  /** interrupt 之后等多久还没收到 turn.terminal,就杀进程并自己补发。 */
  readonly interruptWatchdogMs?: number;
}

/** threadId → 会话(子进程)。子进程退出后从表里删除,下次 ensure 开新会话。 */
export function createSessions({
  db,
  mcp,
  plugins,
  agents,
  ingestor,
  usage,
  interruptWatchdogMs = 10_000,
}: SessionsOptions) {
  const sessions = new Map<string, ProviderSession>();
  const opening = new Map<
    string,
    Promise<{ session: ProviderSession; created: boolean; resumed: boolean; agentId: string }>
  >();
  const watchdogs = new Map<string, ReturnType<typeof setTimeout>>();
  /** 活着的会话是用哪个 agent 开的:线程中途换了 agent,下一回合要丢掉旧会话。 */
  const agentOfSession = new WeakMap<ProviderSession, string>();
  /** 会话结束(或没开成):zulv 的 MCP 令牌和插件桥接的令牌都作废。 */
  const revoke = (threadId: string) => {
    mcp?.revokeThread(threadId);
    plugins?.revokeThread?.(threadId);
  };
  /** 插件的服务出错(读不了存放区之类)不能挡住开会话:只记日志,这次不带插件。 */
  const pluginServers = (projectId: string | null): McpServerConfig[] => {
    if (plugins === undefined) return [];
    try {
      return plugins.serversFor(projectId);
    } catch (error) {
      console.warn("could not prepare plugin MCP servers", error);
      return [];
    }
  };
  const threadAgentId = (threadId: string): string =>
    getThread(db, threadId)?.agentId ?? agents.defaultId();

  const clearWatchdog = (threadId: string) => {
    const timer = watchdogs.get(threadId);
    if (timer !== undefined) clearTimeout(timer);
    watchdogs.delete(threadId);
  };

  async function open(threadId: string, cwd: string) {
    const thread = getThread(db, threadId);
    // 没有 agentId 的是旧线程:当作默认 agent
    const agentId = thread?.agentId ?? agents.defaultId();
    const resolved = agents.get(agentId);
    if (resolved === null) throw new AgentMissingError(agentId);
    const { adapter } = resolved;
    // 上次存下的会话 id:能接回就接回(服务端重启、agent 进程退出之后),接不回由适配器开新会话。
    // 旧线程的会话 id 存在旧的命名空间(适配器 id)下
    const own = getProviderSession(db, threadId, agentId);
    const legacy = own === null && thread?.agentId === undefined;
    const stored = own ?? (legacy ? getProviderSession(db, threadId, adapter.id) : null);
    // 回退 / 分支到新对话之后待做的原生分支;适配器不认(不该出现)就当没有,会话作废
    let branch = own === null ? null : getPendingBranch(db, threadId, agentId);
    if (branch !== null && adapter.capabilities.branching !== true) {
      deleteProviderSession(db, threadId, agentId);
      branch = null;
    }
    const projectId = thread?.projectId;
    let session;
    try {
      session = await adapter.openSession({
        threadId,
        cwd,
        ...(thread?.modelId === undefined ? {} : { model: thread.modelId }),
        ...(thread?.thinkingLevel === undefined ? {} : { thinkingLevel: thread.thinkingLevel }),
        ...(thread?.contextWindow === undefined ? {} : { contextWindow: thread.contextWindow }),
        ...(thread?.runtimeMode === undefined ? {} : { runtimeMode: thread.runtimeMode }),
        ...(thread?.planMode === true ? { planMode: true } : {}),
        // 分支到新对话:记的是源线程的会话,要复制而不是接回
        ...(stored === null || branch?.from !== undefined ? {} : { resume: stored }),
        ...(branch === null ? {} : { branch }),
        ...(plugins?.extrasFor === undefined
          ? {}
          : {
              extras: () =>
                plugins.extrasFor!(threadId, projectId ?? null, agentId).then(
                  (extras) => extras ?? {},
                  (error: unknown) => {
                    console.warn("could not prepare plugin skills and hooks", error);
                    return {};
                  },
                ),
            }),
        ...(mcp === undefined && plugins === undefined
          ? {}
          : {
              // zulv 自己的是 HTTP:agent 不收 HTTP 就不签令牌
              mcpServers: (transports: McpTransports) => [
                ...(projectId === undefined || mcp === undefined || !transports.http
                  ? []
                  : mcp.serversFor(threadId, projectId)),
                ...pluginServers(projectId ?? null).filter((server) => transports[server.type]),
              ],
            }),
      });
    } catch (error) {
      revoke(threadId);
      throw error;
    }
    if (branch !== null && session.resumed)
      // 分支做成了:游标在回退 / 分支时已经退好,锚点还是这一脉的
      putBranchedSession(db, threadId, agentId, session.nativeSessionId);
    else {
      // 开了个和原来无关的新会话(或分支没做成):锚点作废,游标随 put 清零
      if (branch !== null) clearPendingBranch(db, threadId, agentId);
      if (branch !== null || session.nativeSessionId !== stored || !session.resumed)
        clearRunAnchors(db, threadId, agentId);
      putProviderSession(db, threadId, agentId, session.nativeSessionId);
    }
    // 旧命名空间接回来的会话,游标跟着带过来
    if (legacy && stored !== null && session.nativeSessionId === stored)
      markSessionSynced(db, threadId, agentId, getSyncedRunOrdinal(db, threadId, adapter.id));
    // agent 报的斜杠命令按 (agent, 项目) 记下来:会话没开着时 `/` 列表先用它
    const rememberCommands = (commands: ReadonlyArray<SlashCommandInfo>) => {
      if (projectId === undefined) return;
      try {
        saveSlashCommands(db, agentId, projectId, commands);
      } catch {
        // 只是缓存:关服务时数据库已经关了也不要紧
      }
    };
    // 能不能开 Ultracode 要等 agent 把命令列表说完才知道:说完就记下当前模型的,不用等到第一个回合开始
    const learnUltracode = () => {
      const state = session.modelState();
      if (state.modelId === null || state.ultracode === undefined) return;
      try {
        learnModelCapabilities(db, agentId, state.modelId, { ultracode: state.ultracode });
      } catch {
        // 只是缓存:关服务时数据库已经关了也不要紧
      }
    };
    usage?.metrics?.sessionOpened(threadId, session.resumed);
    session.onEvent((event) => {
      if (event.type === "turn.started") usage?.metrics?.begin(threadId, event.runId, agentId);
      else usage?.metrics?.event(threadId, event);
      if (event.type === "commands.updated") {
        learnUltracode();
        return rememberCommands(event.commands);
      }
      if (event.type === "context.updated")
        return ingestor.context(threadId, agentId, event, session.compaction());
      if (event.type === "context.percent")
        return ingestor.contextPercent(threadId, agentId, event.percent, session.compaction());
      if (event.type === "turn.usage") return usage?.record(threadId, agentId, event);
      if (event.type === "turn.credits") {
        // 每点价格按预设(实例的 base)算:几个 Kiro 实例共用一个价格;Qoder 的命令行实例也归到 qoder
        const def = agents.get(agentId)?.agent;
        const provider =
          def === undefined ? agentId : creditProviderOf({ ...def, base: def.base ?? def.id });
        return usage?.credits?.(threadId, agentId, provider, event, {
          id: session.nativeSessionId,
          fresh: !session.resumed,
        });
      }
      if (event.type === "turn.anchor") {
        try {
          setRunAnchor(db, threadId, agentId, event.runId, event.anchor);
        } catch {
          // 关服务时数据库已经关了:少一个锚点只是回退时退回到文字交接
        }
        return;
      }
      if (event.type === "title.updated") return ingestor.agentTitle(threadId, agentId, event.text);
      if (event.type === "promptSuggestion.updated")
        return ingestor.promptSuggestion(threadId, agentId, event.text);
      if (event.type === "mode.changed") return ingestor.modeChanged(threadId, agentId, event);
      if (event.type === "model.changed") return ingestor.modelChanged(threadId, agentId, event);
      if (event.type === "turn.started")
        return ingestor.agentTurnStarted(
          threadId,
          event.runId,
          {
            agentId,
            support: session.compaction(),
            steerable: session.steerTurn !== undefined && session.steering?.() === true,
          },
          session.modelState(),
        );
      if (event.type === "turn.terminal") clearWatchdog(threadId);
      ingestor.handle(threadId, event);
    });
    const known = session.commands?.();
    if (known != null) {
      rememberCommands(known);
      learnUltracode();
    }
    session.onClosed(() => {
      if (sessions.get(threadId) === session) {
        sessions.delete(threadId);
        revoke(threadId);
      }
      clearWatchdog(threadId);
    });
    sessions.set(threadId, session);
    agentOfSession.set(session, agentId);
    return { session, created: true, resumed: session.resumed, agentId };
  }

  /** 关掉某个线程的 agent 会话(线程被删除、或换了 agent)。没有会话就什么也不做。 */
  async function closeThread(threadId: string): Promise<void> {
    clearWatchdog(threadId);
    const session = sessions.get(threadId);
    sessions.delete(threadId);
    revoke(threadId);
    await session?.close();
  }

  return {
    get: (threadId: string): ProviderSession | undefined => sessions.get(threadId),

    count: (): number => sessions.size,

    /** 线程开着的会话用的是 `agentId` 时,它眼下报的斜杠命令;没有会话、换了 agent 或 agent 没报过是 null。 */
    liveCommands(threadId: string, agentId: string): SlashCommand[] | null {
      const session = sessions.get(threadId);
      if (session === undefined || agentOfSession.get(session) !== agentId) return null;
      const commands = session.commands?.();
      return commands == null ? null : normalizeSlashCommands(commands);
    },

    /** `created`:这次新开了 agent 进程;`resumed`:并且接回了此前的对话(否则 agent 不记得)。 */
    async ensure(threadId: string, cwd: string) {
      const agentId = threadAgentId(threadId);
      if (agents.get(agentId) !== null && !agents.isEnabled(agentId))
        throw new AgentDisabledError(agentId);
      const existing = sessions.get(threadId);
      if (existing !== undefined) {
        // 会话记录没了(回退时作废、兜底压缩后重置)或记着待做的分支,说明这个会话记着的历史已经不对:关掉重开
        if (
          agentOfSession.get(existing) === agentId &&
          getProviderSession(db, threadId, agentId) !== null &&
          getPendingBranch(db, threadId, agentId) === null
        )
          return { session: existing, created: false, resumed: true, agentId };
        await closeThread(threadId);
      }
      let pending = opening.get(threadId);
      if (pending === undefined) {
        pending = open(threadId, cwd).finally(() => opening.delete(threadId));
        opening.set(threadId, pending);
      }
      return pending;
    },

    /** 请求停止当前回合;到点还没结束就强杀、丢弃会话,并补发 turn.terminal。 */
    interrupt(threadId: string, runId: string): void {
      const session = sessions.get(threadId);
      if (session === undefined) return;
      session.interruptTurn();
      clearWatchdog(threadId);
      const timer = setTimeout(() => {
        watchdogs.delete(threadId);
        sessions.delete(threadId);
        void session.close();
        ingestor.handle(threadId, {
          type: "turn.terminal",
          runId,
          status: "interrupted",
          error: null,
        });
      }, interruptWatchdogMs);
      watchdogs.set(threadId, timer);
    },

    closeThread,

    /**
     * 兜底压缩之后:关掉会话、丢掉会话记录(含旧命名空间下的),下一回合开新会话,摘要随交接带过去。
     * 幂等:重放时再删一次也一样。
     */
    async reset(threadId: string, agentId: string): Promise<void> {
      await closeThread(threadId);
      deleteProviderSession(db, threadId, agentId);
      const adapterId = agents.get(agentId)?.adapter.id;
      if (adapterId !== undefined) deleteProviderSession(db, threadId, adapterId);
      ingestor.forgetContext(threadId);
    },

    async closeAll(): Promise<void> {
      for (const threadId of [...watchdogs.keys()]) clearWatchdog(threadId);
      const all = [...sessions.values()];
      for (const threadId of sessions.keys()) revoke(threadId);
      sessions.clear();
      await Promise.allSettled(all.map((session) => session.close()));
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
