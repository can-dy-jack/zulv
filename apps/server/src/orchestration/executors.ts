import {
  isCompactRun,
  isInlineImage,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  type Attachment,
  type DomainEvent,
  type MessageRef,
  type Run,
  type RuntimeAnswer,
  type Thread,
  type ThreadWorktree,
} from "@zulv/contracts";
import type { AgentResolver } from "../agents/agents.ts";
import { withAttachedFiles, type AttachmentStore } from "../threads/attachments.ts";
import {
  learnModelCapabilities,
  learnPlanModeSupport,
  learnSmartApproveSupport,
} from "../agents/agentModels.ts";
import type { Db } from "../persistence/db.ts";
import { nowIso } from "../persistence/db.ts";
import { ref } from "../messages.ts";
import type { OutboxRow } from "./outbox.ts";
import type { Ingestor } from "../provider/ingestor.ts";
import {
  compactPrompt,
  latestCompactionIndex,
  renderHandoff,
  withHandoff,
} from "../provider/handoff.ts";
import { AgentDisabledError, AgentMissingError, type Sessions } from "../provider/sessions.ts";
import {
  getRun,
  getRuntimeRequest,
  getThread,
  getTurnItem,
  listThreadItems,
  loadProjection,
} from "./projection.ts";
import {
  beginRunAnchor,
  getSyncedRunOrdinal,
  markSessionSynced,
} from "../provider/providerSessions.ts";
import { ensureThreadCwd, getProjectRecord } from "../workspace/projects.ts";
import type { Sink } from "./sink.ts";
import type { Terminals } from "../workspace/terminals.ts";
import { firstUserText, renderTitleContext, type TitleGenerator } from "../threads/threadTitle.ts";
import { removeWorktree } from "../workspace/worktree.ts";
import { otherWorktreeUsers } from "../workspace/worktreeCleanup.ts";
import { deleteThreadCheckpointRefs } from "../workspace/checkpoint.ts";
import type { Executors } from "./worker.ts";
import { steerTarget } from "./decide.ts";
import type { ProviderSession } from "@zulv/provider-core/server/adapter";
import type { RunMetrics } from "../usage/runMetrics.ts";
import { withHookContext } from "@zulv/plugins";
import type { HookEvents } from "../plugins/hookEvents.ts";

/** 检查点服务的接缝(M10 实现)。 */
export interface CheckpointService {
  captureBaseline(input: { threadId: string; runOrdinal: number; cwd: string }): Promise<void>;
  captureFinal(runId: string): Promise<void>;
  /**
   * 撤销本线程第 `ordinal` 轮起改过的文件(只动能确认是它改的);不是 Git 项目、没有那个检查点、
   * 或同一工作树里有别的对话在跑时抛错。`backup`:还原前的工作区快照 ref,没动文件是 null。
   */
  restoreFiles(
    threadId: string,
    ordinal: number,
  ): Promise<{ restored: number; skipped: number; backup: string | null }>;
  /** 删掉序号 ≥ `fromOrdinal` 的检查点 ref。 */
  prune(threadId: string, fromOrdinal: number): Promise<void>;
  /** 分支线程:从源线程复制检查点 ref(按 run 序号对应)。 */
  copyFrom(input: {
    sourceThreadId: string;
    threadId: string;
    refs: ReadonlyArray<{ from: number; to: number }>;
  }): Promise<void>;
}

export interface ExecutorDeps {
  readonly terminals: Terminals;
  /** 网页版内置浏览器的端口转发:删线程时关掉只被它用着的。 */
  readonly previews?: { closeThread(threadId: string): void };
  /** worktree 的存放根目录:删除时只允许动这里面的目录。 */
  readonly worktreeRoot: string;
  readonly db: Db;
  readonly sink: Sink;
  readonly sessions: Sessions;
  readonly ingestor: Ingestor;
  readonly agents: AgentResolver;
  readonly attachments: AttachmentStore;
  /** 某个 agent 的某个模型收不收图片(`imageInputOf`)。 */
  readonly imageInput: (agentId: string, modelId: string | null) => "yes" | "no" | "unknown";
  /** 线程选的模型和上下文大小对应哪个模型 id(`modelForContext`);不传就用线程选的模型。 */
  readonly modelFor?: (
    agentId: string,
    modelId: string,
    contextWindow: number | undefined,
  ) => string;
  /** 没有就不起标题:请求直接结束,标题保持原样。 */
  readonly titles: TitleGenerator | undefined;
  /** 第一条消息的标题:先等 agent 自己推标题多久,没等到再用我们的生成器(默认 10 秒)。 */
  readonly titleAgentGraceMs?: number;
  readonly checkpoints?: CheckpointService | undefined;
  /** 回合用时(`usage/runMetrics.ts`):发出回合前、回答审批后告诉它。 */
  readonly runMetrics?: Pick<RunMetrics, "begin" | "answered">;
  /** 插话等 agent 回话最多等多久(默认 15 秒),到点当作没送进去。 */
  readonly steerTimeoutMs?: number;
  /** 插件的 SessionStart / UserPromptSubmit hook(`plugins/hookEvents.ts`);不传就不跑。 */
  readonly hooks?: Pick<
    HookEvents,
    "sessionCreated" | "hasPromptHooks" | "cancel" | "beforePrompt"
  >;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 新开的 ACP 会话等 agent 公布命令(判断能不能原生压缩)最多等多久。 */
const COMMANDS_WAIT_MS = 2000;

const formatTokens = (value: number): string =>
  value >= 1_000_000
    ? `${Math.round(value / 100_000) / 10}M`
    : value >= 1000
      ? `${Math.round(value / 1000)}K`
      : String(value);

/** 序号大于 `afterRunOrdinal` 的 run 的条目(0 = 全部)。 */
function missedItems(db: Db, threadId: string, afterRunOrdinal: number) {
  const items = listThreadItems(db, threadId);
  if (afterRunOrdinal === 0) return items;
  const missed = new Set(
    (loadProjection(db, threadId)?.runs ?? [])
      .filter((run) => run.ordinal > afterRunOrdinal)
      .map((run) => run.id),
  );
  return items.filter((item) => missed.has(item.runId));
}

/** 这个 run 之前最近一个已经开始、记过 agent 的 run 用的 agent;不知道(旧 run 没记)时为 undefined。 */
function previousAgentId(db: Db, run: Run): string | undefined {
  return (loadProjection(db, run.threadId)?.runs ?? [])
    .filter((other) => other.ordinal < run.ordinal && other.startedAt !== null)
    .sort((a, b) => b.ordinal - a.ordinal)[0]?.agentId;
}

export function createExecutors({
  terminals,
  previews,
  worktreeRoot,
  db,
  sink,
  sessions,
  ingestor,
  agents,
  attachments,
  imageInput,
  modelFor,
  titles,
  titleAgentGraceMs = 10_000,
  checkpoints,
  runMetrics,
  steerTimeoutMs = 15_000,
  hooks,
}: ExecutorDeps): Executors {
  /** 消息的附件:图片读出本体随 prompt 发,文件只取路径;有一个取不到就返回它。 */
  const loadAttachments = (
    list: ReadonlyArray<Attachment>,
  ):
    | {
        images: { mimeType: string; data: string }[];
        files: { path: string; attachment: Attachment }[];
      }
    | { missing: Attachment } => {
    const images: { mimeType: string; data: string }[] = [];
    const files: { path: string; attachment: Attachment }[] = [];
    for (const attachment of list) {
      if (isInlineImage(attachment)) {
        const stored = attachments.read(attachment.id);
        if (stored === null) return { missing: attachment };
        images.push({ mimeType: attachment.mimeType, data: stored.bytes.toString("base64") });
      } else {
        const path = attachments.pathOf(attachment);
        if (path === null) return { missing: attachment };
        files.push({ path, attachment });
      }
    }
    return { images, files };
  };
  return {
    // 发出 prompt 就返回,不等回合结束;结束走适配器事件流 → ingestor。
    "provider-turn.start": async ({ runId }: { runId: string }) => {
      const run = getRun(db, runId);
      if (run === null || run.status !== "starting") return;
      const thread = getThread(db, run.threadId);
      const userItem = getTurnItem(db, run.userItemId);
      const compacting = isCompactRun(run);
      if (thread === null || userItem === null) {
        ingestor.finishRun(run.threadId, runId, "failed", ref("run.threadMissing"));
        return;
      }

      let ready;
      try {
        ready = await ensureThreadCwd(db, thread);
      } catch (error) {
        ingestor.finishRun(
          thread.id,
          runId,
          "failed",
          ref(thread.worktree === undefined ? "run.cwdFailed" : "run.worktreeFailed", {
            detail: message(error),
          }),
        );
        return;
      }

      let ensured;
      try {
        ensured = await sessions.ensure(thread.id, thread.cwd);
      } catch (error) {
        ingestor.finishRun(
          thread.id,
          runId,
          "failed",
          error instanceof AgentMissingError
            ? ref("run.agentMissing", { agent: error.agentId })
            : error instanceof AgentDisabledError
              ? ref("run.agentDisabled", { agent: error.agentId })
              : ref("run.agentStartFailed", { detail: message(error) }),
        );
        return;
      }
      // 新开的会话(不是接回的):发第一条消息之前跑插件的 SessionStart
      if (ensured.created && !ensured.resumed) hooks?.sessionCreated(ensured.session);
      // 开会话时 agent 可能自己换了模型或强度(omp 进计划模式),线程已经跟上(`ingestor.modelChanged`):按最新的来
      const wanted = getThread(db, thread.id) ?? thread;
      // 线程中途换过模型:活着的会话要先切过去,这个回合才用新模型(刚开的会话已经在用它,这里什么都不做)
      if (wanted.modelId !== undefined) {
        try {
          // 没有"上下文大小"选项、把 1M 当成另一个模型 id 的 agent:按线程选的大小挑 `X` 还是 `X[1m]`
          await ensured.session.setModel(
            modelFor?.(ensured.agentId, wanted.modelId, wanted.contextWindow) ?? wanted.modelId,
          );
        } catch (error) {
          ingestor.finishRun(
            thread.id,
            runId,
            "failed",
            ref("run.agentStartFailed", { detail: message(error) }),
          );
          return;
        }
      }
      // 思考强度同理;agent 不接受只提示,回合照常(用它自己的设置)
      const settingNotices: MessageRef[] = [];
      if (wanted.thinkingLevel !== undefined) {
        try {
          await ensured.session.setThinkingLevel(wanted.thinkingLevel);
        } catch (error) {
          settingNotices.push(
            ref("run.thinkingLevelFailed", {
              level: wanted.thinkingLevel,
              detail: message(error),
            }),
          );
        }
      }
      // 上下文大小同理
      if (thread.contextWindow !== undefined) {
        try {
          await ensured.session.setContextWindow(thread.contextWindow);
        } catch (error) {
          settingNotices.push(
            ref("run.contextWindowFailed", {
              size: formatTokens(thread.contextWindow),
              detail: message(error),
            }),
          );
        }
      }
      // 速度档同理:当前模型没有这一档就什么都不做,agent 不接受只提示
      if (wanted.speed !== undefined && ensured.session.setSpeed !== undefined) {
        try {
          await ensured.session.setSpeed(wanted.speed);
        } catch (error) {
          settingNotices.push(
            ref("run.speedFailed", { speed: wanted.speed, detail: message(error) }),
          );
        }
      }
      // 用户起的标题写进 agent 自己的会话记录(改名时会话没开着的,在这里补上);写不进去不影响回合
      if (thread.titleRenamed === true)
        await ensured.session.setTitle?.(thread.title).catch(() => {});
      // 权限模式:请求的处理已经按它生效,这里把原生模式也切过去;agent 不接受只提示,回合照常
      if (thread.runtimeMode !== undefined) {
        try {
          await ensured.session.setRuntimeMode(thread.runtimeMode);
        } catch (error) {
          settingNotices.push(
            ref("run.runtimeModeFailed", { mode: thread.runtimeMode, detail: message(error) }),
          );
        }
      }
      // 有的 agent(目前只有 fx)的原生模式切换会写穿它自己的全局配置:切成功适配器记着待提示,
      // 这里取出来写进时间线(开会话时已经切过的也在这一次一起提示);模式没再变就不重复提示
      const persistedMode = ensured.session.consumeGlobalModeSwitch?.() ?? null;
      if (persistedMode !== null) {
        settingNotices.push(ref("run.runtimeModePersisted", { mode: persistedMode }));
      }
      // 计划模式同理;agent 没有计划模式就提示并关掉开关(不然每个回合都提示一遍)
      const planSupport = ensured.session.planMode?.() ?? "none";
      learnPlanModeSupport(db, ensured.agentId, planSupport);
      // smart-approve 同理,只学习、不提示(界面按学到的结果决定提供不提供这一档)
      learnSmartApproveSupport(db, ensured.agentId, ensured.session.smartApprove?.() ?? false);
      // 这个回合是不是真的在计划模式里跑(记到 run 上)
      let planning = false;
      if (thread.planMode === true && planSupport === "none") {
        settingNotices.push(ref("run.planModeUnsupported"));
        sink.writeIfThread(thread.id, (current) =>
          current.planMode !== true
            ? null
            : {
                events: [
                  {
                    type: "thread.planModeChanged",
                    threadId: thread.id,
                    occurredAt: nowIso(),
                    payload: { ...current, planMode: false },
                  },
                ],
              },
        );
      } else if (thread.planMode !== undefined && ensured.session.setPlanMode !== undefined) {
        try {
          await ensured.session.setPlanMode(thread.planMode);
          planning = thread.planMode;
        } catch (error) {
          settingNotices.push(
            ref("run.planModeFailed", { on: String(thread.planMode), detail: message(error) }),
          );
        }
      }
      // Ultracode:线程明确选过才校准(没选过不去动 agent 自己的设置);要先等 agent 把命令列表说完才知道支不支持。
      // 放在强度之后:改强度会让 Claude Code 顺手关掉它
      if (thread.ultracode !== undefined && ensured.session.setUltracode !== undefined) {
        try {
          if (ensured.created) await ensured.session.whenReady?.(COMMANDS_WAIT_MS);
          await ensured.session.setUltracode(thread.ultracode);
        } catch (error) {
          settingNotices.push(ref("run.ultracodeFailed", { detail: message(error) }));
        }
      }
      // 记住这个模型有哪几档强度、能不能开 Ultracode、有哪几档速度(下次不用开会话也能选)
      const state = ensured.session.modelState();
      if (state.modelId !== null)
        learnModelCapabilities(db, ensured.agentId, state.modelId, {
          ...(state.thinking === null ? {} : { thinkingLevels: state.thinking.available }),
          ...(state.context === undefined || state.context === null
            ? {}
            : { contextWindows: state.context.available }),
          ...(state.ultracode === undefined ? {} : { ultracode: state.ultracode }),
          ...(state.speed === undefined ? {} : { speeds: state.speed.available }),
        });
      if (getRun(db, runId)?.status !== "starting") return;

      try {
        await checkpoints?.captureBaseline({
          threadId: thread.id,
          runOrdinal: run.ordinal,
          cwd: thread.cwd,
        });
      } catch (error) {
        console.warn("baseline checkpoint failed", error);
      }

      // 压缩要知道 agent 能不能自己压:新开的 ACP 会话等它把命令列表报上来
      if (compacting && ensured.created) await ensured.session.whenReady?.(COMMANDS_WAIT_MS);
      const support = ensured.session.compaction();
      // 会话接不回(agent 不记得此前的对话)时原生压缩没有意义:走兜底,把交接和总结要求一起发
      const fresh = ensured.created && !ensured.resumed && run.ordinal > 1;
      const nativeCompact =
        compacting && support.native && !fresh && ensured.session.compact !== undefined;
      ingestor.beginRun(thread.id, runId, {
        agentId: ensured.agentId,
        support: compacting ? { ...support, native: nativeCompact } : support,
      });
      // worktree 的创建后脚本失败:提示一下,但 run 照常(worktree 已建好,重发也不会重跑脚本)
      if (ready.setupFailed !== undefined)
        ingestor.notice(
          thread.id,
          runId,
          ref("worktree.setupFailed", { detail: ready.setupFailed }),
        );
      for (const notice of settingNotices) ingestor.notice(thread.id, runId, notice);
      // 切计划模式时 agent 也可能换模型(线程跟上了):记实际用的
      const modelId = (getThread(db, thread.id) ?? wanted).modelId;
      const started = sink.writeIfRunActive(thread.id, runId, (current) =>
        current.status !== "starting"
          ? null
          : {
              events: [
                {
                  type: "run.updated",
                  threadId: thread.id,
                  occurredAt: nowIso(),
                  payload: {
                    ...current,
                    status: "running",
                    startedAt: nowIso(),
                    agentId: ensured.agentId,
                    ...(modelId === undefined
                      ? state.modelId === null || state.modelId === ""
                        ? {}
                        : { defaultModelId: state.modelId }
                      : { modelId }),
                    ...(state.thinking?.current == null || state.thinking.current === ""
                      ? {}
                      : { thinkingLevel: state.thinking.current }),
                    ...(!compacting && planning ? { planMode: true as const } : {}),
                    ...(!compacting && canSteer(ensured.session)
                      ? { steerable: true as const }
                      : {}),
                  },
                },
              ],
            },
      );
      if (!started) return;

      // 新开的会话:接不回(换了 Provider,或旧会话没了)就把此前的对话整段交给它;
      // 接回了原会话,只补发它游标之后错过的回合(别的 Provider 在中间跑的那几轮)
      const cursor =
        ensured.created && ensured.resumed
          ? getSyncedRunOrdinal(db, thread.id, ensured.agentId)
          : 0;
      const delta = ensured.resumed && cursor > 0;
      const handoffItems =
        ensured.created && run.ordinal > 1 && (!ensured.resumed || delta)
          ? missedItems(db, thread.id, delta ? cursor : 0)
          : null;
      // 交接时历史里的图片也一并带上(最近的几张):agent 收图片、模型没被确认不收才带,否则只在文字里注明名字
      const historyImages: { mimeType: string; data: string }[] = [];
      if (
        handoffItems !== null &&
        ensured.session.acceptsImages !== false &&
        imageInput(ensured.agentId, modelId ?? null) !== "no"
      ) {
        const recent = handoffItems
          .filter((item) => item.runId !== runId)
          .flatMap((item) => item.attachments ?? [])
          .filter(isInlineImage)
          .slice(-MAX_IMAGES);
        for (const attachment of recent) {
          const stored = attachments.read(attachment.id);
          if (stored !== null && stored.bytes.length <= MAX_IMAGE_BYTES)
            historyImages.push({
              mimeType: attachment.mimeType,
              data: stored.bytes.toString("base64"),
            });
        }
      }
      const handoff =
        handoffItems === null
          ? null
          : renderHandoff(
              handoffItems,
              runId,
              undefined,
              delta ? "delta" : "full",
              historyImages.length,
              (attachment) => attachments.pathOf(attachment),
            );
      // 用户自己让对话从某处重新开始(回退、分支后的第一轮):新会话是预料之中的,不提示;
      // 只有同时换了 Provider 才照常写交接提示(时间线画成"上下文交接"那一行)
      const restarted =
        run.rewind !== undefined ||
        (thread.forkedFrom !== undefined && run.ordinal === thread.forkedFrom.throughOrdinal + 1);
      if (
        ensured.created &&
        run.ordinal > 1 &&
        (!restarted || previousAgentId(db, run) !== ensured.agentId)
      )
        ingestor.notice(
          thread.id,
          runId,
          ref(
            ensured.resumed
              ? handoff === null
                ? "session.resumed"
                : "session.handoffDelta"
              : handoff === null
                ? "session.fresh"
                : latestCompactionIndex(handoffItems ?? [], runId) >= 0
                  ? "session.compacted"
                  : "session.handoff",
          ),
        );
      const loaded = loadAttachments(userItem.attachments ?? []);
      if ("missing" in loaded) {
        ingestor.finishRun(
          thread.id,
          runId,
          "failed",
          ref("run.attachmentMissing", { name: loaded.missing.name }),
        );
        return;
      }
      const images = [...(handoff === null ? [] : historyImages), ...loaded.images];
      // 插件的 hook:新会话先 SessionStart,再 UserPromptSubmit(Stop 续轮不跑);拒绝就不发,上下文接在消息后面
      let hookContexts: ReadonlyArray<{ plugin: string; context: string }> = [];
      if (!compacting && hooks !== undefined) {
        const outcome = await hooks.beforePrompt(
          runId,
          {
            projectId: thread.projectId,
            threadId: thread.id,
            agentId: ensured.agentId,
            sessionId: ensured.session.nativeSessionId,
            cwd: thread.cwd,
          },
          ensured.session,
          run.origin === "hook" ? "" : userItem.text,
          run.origin !== "hook",
        );
        if (outcome.kind === "cancelled" || getRun(db, runId)?.status !== "running") {
          ingestor.finishRun(thread.id, runId, "interrupted", null);
          return;
        }
        if (outcome.kind === "deny") {
          ingestor.finishRun(
            thread.id,
            runId,
            "failed",
            outcome.failed
              ? ref("plugin.hookFailed", { plugin: outcome.plugin })
              : ref("plugin.promptDenied", { plugin: outcome.plugin, reason: outcome.reason }),
          );
          return;
        }
        hookContexts = outcome.contexts;
      }
      // 能原生分支的 agent:记下这个回合开始前会话看过到哪,锚点等它报上来(回退 / 分支时用)
      if (!compacting && agents.get(ensured.agentId)?.adapter.capabilities.branching === true)
        beginRunAnchor(db, {
          threadId: thread.id,
          provider: ensured.agentId,
          runId,
          ordinal: run.ordinal,
          syncedBefore: getSyncedRunOrdinal(db, thread.id, ensured.agentId),
        });
      try {
        runMetrics?.begin(thread.id, runId, ensured.agentId);
        if (nativeCompact) {
          const instructions = run.compactInstructions;
          ensured.session.compact!({
            runId,
            ...(instructions === undefined ? {} : { instructions }),
          });
        } else {
          const text = compacting
            ? compactPrompt(run.compactInstructions)
            : withHookContext(
                run.origin === "hook"
                  ? (run.hookPrompt ?? "")
                  : withAttachedFiles(userItem.text, loaded.files),
                hookContexts,
              );
          ensured.session.startTurn({
            runId,
            text: handoff === null ? text : withHandoff(handoff, text),
            ...(images.length === 0 ? {} : { images }),
          });
        }
        markSessionSynced(db, thread.id, ensured.agentId, run.ordinal);
      } catch (error) {
        ingestor.finishRun(thread.id, runId, "failed", message(error));
      }
    },

    // 插话:送进去由适配器发 turn.steered(ingestor 把消息并进当前回合);送不进去就留在队列里
    "provider-turn.steer": async ({ runId }: { runId: string }) => {
      const queued = getRun(db, runId);
      if (queued === null || queued.status !== "queued" || queued.steering !== true) return;
      const projection = loadProjection(db, queued.threadId);
      const target = projection === null ? undefined : steerTarget(projection);
      const session = sessions.get(queued.threadId);
      let accepted = false;
      // 有 UserPromptSubmit hook:插话要先过 hook,改走排队(轮到它时在 provider-turn.start 里跑)
      const hooked =
        hooks?.hasPromptHooks(getThread(db, queued.threadId)?.projectId ?? null) === true;
      if (!hooked && target !== undefined && session !== undefined && canSteer(session)) {
        const loaded = loadAttachments(queued.queuedAttachments ?? []);
        if (!("missing" in loaded))
          accepted = await withTimeout(
            session.steerTurn!({
              runId: target.id,
              steerId: queued.id,
              text: withAttachedFiles(queued.queuedText ?? "", loaded.files),
              ...(loaded.images.length === 0 ? {} : { images: loaded.images }),
            }),
            steerTimeoutMs,
          ).catch(() => false);
      }
      if (!accepted) clearSteering(sink, db, queued.threadId, runId);
    },

    "provider-turn.interrupt": async ({ runId }: { runId: string }) => {
      const run = getRun(db, runId);
      if (run === null || run.status === "completed" || run.status === "failed") return;
      if (run.status === "interrupted") return;
      // 还在等插件的 hook(消息还没发出,或回合已经结束在跑 Stop):由 hook 那边收尾,不去打断 agent
      if (hooks?.cancel(runId) === true) return;
      sessions.interrupt(run.threadId, runId);
    },

    "runtime-request.respond": async ({
      requestId,
      optionId,
      answers,
    }: {
      requestId: string;
      optionId: string;
      answers?: ReadonlyArray<RuntimeAnswer>;
    }) => {
      const request = getRuntimeRequest(db, requestId);
      if (request === null) return;
      const session = sessions.get(request.threadId);
      if (session === undefined) {
        sink.write(request.threadId, [
          {
            type: "runtime-request.updated",
            threadId: request.threadId,
            occurredAt: nowIso(),
            payload: { ...request, status: "cancelled" },
          },
        ]);
        return;
      }
      if (request.background !== true) runMetrics?.answered(request.runId);
      session.respondToRequest({
        nativeKey: request.id.slice(request.runId.length + 1),
        optionId,
        ...(answers === undefined ? {} : { answers }),
      });
    },

    // 线程删除后的善后。每一步都幂等(重试、重启后重放都安全)。
    "thread.cleanup": async ({
      threadId,
      projectId,
      worktree,
      discardWorktree,
    }: {
      threadId: string;
      projectId: string;
      worktree?: ThreadWorktree;
      discardWorktree: boolean;
    }) => {
      await sessions.closeThread(threadId);
      terminals.closeThread(threadId);
      previews?.closeThread(threadId);
      attachments.removeThread(threadId);
      // 项目可能已经移除(连同线程一起):照样要清掉它仓库里的检查点和 worktree
      const project = getProjectRecord(db, projectId)?.project;
      if (project === undefined || !project.isGit) return;
      await deleteThreadCheckpointRefs(project.rootPath, threadId);
      // 几个线程可以共用一个 worktree:线程已经删了,还有别的线程在用就留着,最后一个才真的删
      if (
        worktree !== undefined &&
        discardWorktree &&
        otherWorktreeUsers(db, worktree.path).length === 0
      )
        await removeWorktree(project.rootPath, threadId, worktree, worktreeRoot, {
          teardown: project.worktreeTeardown,
        });
    },

    // 权限模式改了:立刻应用到活着的会话(没有会话就算了,下一回合开始时会应用)。失败不报:回合开始时会再试并提示
    // 全局持久化的切换( fx )也不在这里提示:这时没有进行中的 run 挂提示,适配器留着待提示标记,
    // 下一回合开始时一起写进时间线
    "provider-session.runtime-mode": async (_payload: Record<string, never>, row) => {
      const thread = getThread(db, row.thread_id);
      if (thread?.runtimeMode === undefined) return;
      await sessions
        .get(thread.id)
        ?.setRuntimeMode(thread.runtimeMode)
        .catch(() => {});
    },

    // 计划模式开关变了:同上
    "provider-session.plan-mode": async (_payload: Record<string, never>, row) => {
      const thread = getThread(db, row.thread_id);
      if (thread?.planMode === undefined) return;
      await sessions
        .get(thread.id)
        ?.setPlanMode?.(thread.planMode)
        .catch(() => {});
    },

    // 用户改了标题:写进活着的会话(没有会话就算了,下一回合开始时会写)
    "provider-session.title": async (_payload: Record<string, never>, row) => {
      const thread = getThread(db, row.thread_id);
      if (thread?.titleRenamed !== true) return;
      await sessions
        .get(thread.id)
        ?.setTitle?.(thread.title)
        .catch(() => {});
    },

    // 兜底压缩之后丢掉旧会话:下一回合开新会话,摘要随交接带过去
    "provider-session.reset": async ({ agentId }: { agentId: string }, row) => {
      await sessions.reset(row.thread_id, agentId);
    },

    // 回退的善后,排在新 run 的 provider-turn.start 之前。还原失败就抛错(新 run 由失败处理记为失败);
    // 其余几步幂等,重启后重放也安全
    "thread.rewind": async (
      {
        runId,
        fromRunOrdinal,
        restoreFiles,
      }: { runId: string; fromRunOrdinal: number; restoreFiles: boolean },
      row,
    ) => {
      let outcome: { restored: number; skipped: number; backup: string | null } | null = null;
      if (restoreFiles) {
        if (checkpoints === undefined) throw new Error("Checkpoints are not available.");
        outcome = await checkpoints.restoreFiles(row.thread_id, fromRunOrdinal);
      }
      await checkpoints?.prune(row.thread_id, fromRunOrdinal).catch((error: unknown) => {
        console.warn("pruning checkpoints failed", error);
      });
      // 会话记录在回退的事务里已经删了;活着的进程也关掉(ensure 也会发现它过期,这里只是早点释放)
      await sessions.closeThread(row.thread_id);
      ingestor.forgetContext(row.thread_id);
      if (outcome !== null && outcome.backup !== null)
        ingestor.notice(
          row.thread_id,
          runId,
          ref("run.filesRestored", {
            count: String(outcome.restored),
            skipped: String(outcome.skipped),
            backup: outcome.backup,
          }),
        );
    },

    // 分支线程:复制检查点 ref。worktree 在第一次用到时才建(prepareThreadCwd 按复制过来的检查点还原文件)
    "thread.fork.prepare": async (
      {
        sourceThreadId,
        refs,
      }: { sourceThreadId: string; refs: ReadonlyArray<{ from: number; to: number }> },
      row,
    ) => {
      await checkpoints?.copyFrom({ sourceThreadId, threadId: row.thread_id, refs });
    },

    "checkpoint.capture": async ({ runId }: { runId: string }) => {
      await checkpoints?.captureFinal(runId);
    },

    // 用便宜的模型起标题。结果只在这次请求还是线程当前的请求时才写入(其间被改名、重新触发、删除都算过期)。
    "thread.title.generate": async (
      { requestId, mode }: { requestId: string; mode: "initial" | "regenerate" },
      row,
    ) => {
      if (mode === "initial") {
        // 不少 agent 自己会起标题(见 Ingestor.agentTitle):先给它们一点时间,来了这个请求就过期了
        const deadline = Date.now() + titleAgentGraceMs;
        while (Date.now() < deadline) {
          if (getThread(db, row.thread_id)?.titleRegeneration?.requestId !== requestId) return;
          await new Promise((resolve) => setTimeout(resolve, Math.min(250, titleAgentGraceMs)));
        }
      }
      const thread = getThread(db, row.thread_id);
      if (thread === null || thread.titleRegeneration?.requestId !== requestId) return;
      const items = listThreadItems(db, thread.id);
      const text = mode === "initial" ? firstUserText(items) : renderTitleContext(items);
      if (text === "") throw new Error("There is nothing to title yet.");
      const title =
        (await titles?.generate({
          agentId: thread.agentId ?? agents.defaultId(),
          mode,
          text,
          previousTitle: thread.title,
        })) ?? null;
      sink.writeIfThread(thread.id, (current) =>
        current.titleRegeneration?.requestId !== requestId
          ? null
          : { events: [settleTitle(current, { title })] },
      );
    },
  };
}

/**
 * 标题生成结束:去掉"正在生成"和上次的错误。成功换了标题(`title`)就同时取消"用户自己定的"标记;
 * 没换(`title: null`)就保持原样;失败(`error`)只记下原因。
 */
function settleTitle(
  thread: Thread,
  outcome: { readonly title: string | null } | { readonly error: MessageRef },
): DomainEvent {
  const { titleRegeneration: _regeneration, titleError: _error, ...rest } = thread;
  let payload: Thread = rest;
  if ("error" in outcome) payload = { ...rest, titleError: outcome.error };
  else if (outcome.title !== null) {
    const { titleRenamed: _renamed, ...base } = rest;
    payload = { ...base, title: outcome.title };
  }
  return { type: "thread.titleChanged", threadId: thread.id, occurredAt: nowIso(), payload };
}

/** 会话支持插话。 */
const canSteer = (session: ProviderSession): boolean =>
  session.steerTurn !== undefined && session.steering?.() === true;

/** 到点还没结果就当 false(不 reject)。 */
function withTimeout(task: Promise<boolean>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    task,
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** 插话没送进去:去掉排队 run 的 `steering`(它还在排队、还带着标记时),照常等着轮到它。 */
export function clearSteering(sink: Sink, db: Db, threadId: string, runId: string): void {
  sink.writeIfThread(threadId, () => {
    const run = getRun(db, runId);
    if (run === null || run.status !== "queued" || run.steering !== true) return null;
    const { steering: _steering, ...rest } = run;
    return {
      events: [{ type: "run.updated", threadId, occurredAt: nowIso(), payload: rest }],
    };
  });
}

/** 副作用永久失败时,把失败写回领域状态。 */
export function createFailureHandler(ingestor: Ingestor, sink: Sink, db: Db) {
  return (row: OutboxRow, error: unknown): void => {
    if (row.effect_type === "provider-turn.steer") {
      const { runId } = JSON.parse(row.payload_json) as { runId: string };
      clearSteering(sink, db, row.thread_id, runId);
      return;
    }
    if (row.effect_type === "provider-turn.start") {
      const { runId } = JSON.parse(row.payload_json) as { runId: string };
      ingestor.finishRun(row.thread_id, runId, "failed", message(error));
    } else if (row.effect_type === "thread.rewind") {
      // 文件没还原成:新 run 不开始(排在后面的 provider-turn.start 看到它已结束会直接退出)
      const { runId } = JSON.parse(row.payload_json) as { runId: string };
      ingestor.finishRun(
        row.thread_id,
        runId,
        "failed",
        ref("run.restoreFailed", { detail: message(error) }),
      );
    } else if (row.effect_type === "thread.title.generate") {
      // 标题保持现状(第一条消息的开头,或原来的标题),只记下为什么没换成功
      const { requestId } = JSON.parse(row.payload_json) as { requestId: string };
      sink.writeIfThread(row.thread_id, (current) =>
        current.titleRegeneration?.requestId !== requestId
          ? null
          : {
              events: [
                settleTitle(current, {
                  error: ref("title.generationFailed", { detail: message(error) }),
                }),
              ],
            },
      );
    } else console.error(`effect ${row.effect_type} failed`, error);
  };
}
