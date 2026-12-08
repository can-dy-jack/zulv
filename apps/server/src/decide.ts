import { join } from "node:path";
import {
  MAX_ATTACHMENTS,
  MAX_QUEUED_RUNS,
  MAX_THREAD_TITLE_CHARS,
  isActiveRunStatus,
  isScratchProject,
  isShellVisibleRun,
  threadActivityAt,
  type Attachment,
  type Command,
  type DomainEvent,
  type EffectRequest,
  type EffectType,
  type Project,
  type Run,
  type Thread,
  type ThreadProjection,
} from "@zulv/contracts";
import { clipGraphemes, seedTitle } from "./threadTitle.ts";

export type Decision =
  | {
      readonly ok: true;
      readonly events: ReadonlyArray<DomainEvent>;
      readonly effects: ReadonlyArray<EffectRequest>;
      readonly cancelEffectTypes?: ReadonlyArray<EffectType>;
    }
  | { readonly ok: false; readonly error: string };

export interface DecideContext {
  readonly now: string;
  readonly project: Project | null;
  /** worktree 的存放根目录;线程的 worktree 路径由它和 threadId 决定。 */
  readonly worktreeRoot: string;
  /** 项目目录在仓库里的相对路径(子目录项目);worktree 线程的 cwd 要定在 worktree 里对应的子目录。 */
  readonly worktreeSubdir?: string | undefined;
  /** 新线程用的 agent:string = 已确认存在;null = 不认识;undefined = 没有 agent 的概念(测试)。 */
  readonly agentId?: string | null | undefined;
  /** 那个 agent 在设置里被关掉了。 */
  readonly agentDisabled?: boolean | undefined;
  /** `message.dispatch` 的附件,服务端核对过、用它自己记的元数据(不信命令里带的);没有附件或不支持附件就没有。 */
  readonly attachments?: ReadonlyArray<Attachment> | undefined;
  /** 附件核对没通过的原因(不存在、属于别的线程)。 */
  readonly attachmentError?: string | undefined;
  /** 线程当前的模型(agent 自己上报)确定不接受图片。 */
  readonly imagesBlocked?: boolean | undefined;
  /** 线程的第一条消息之后自动起标题(服务端装了标题生成器才开;测试默认不开,免得碰外部命令)。 */
  readonly autoTitle?: boolean | undefined;
}

/** 线程的 worktree:路径与分支名只由 threadId 决定,所以重复创建是幂等的。 */
export function worktreeFor(root: string, project: Project, threadId: string) {
  return {
    path: join(root, project.id.slice(0, 8), threadId),
    branch: `zulv/${threadId.slice(0, 8)}`,
  };
}

/** "无项目"线程各有一个子目录:按创建日期和 threadId 命名,只由命令决定,重复创建也幂等。 */
export function scratchFolderFor(project: Project, threadId: string, now: string): string {
  return join(project.rootPath, `${now.slice(0, 10)}-${threadId.slice(0, 8)}`);
}

const MAX_MODEL_ID_LENGTH = 512;
const validModelId = (modelId: string): boolean =>
  modelId !== "" && modelId.length <= MAX_MODEL_ID_LENGTH;
const MAX_THINKING_LEVEL_LENGTH = 64;
const validThinkingLevel = (level: string): boolean =>
  level !== "" && level.length <= MAX_THINKING_LEVEL_LENGTH;

/** 自动生成标题超过这么久还没结果,就当它丢了:允许再点一次"重新生成标题"。 */
const TITLE_GENERATION_STALE_MS = 120_000;

const reject = (error: string): Decision => ({ ok: false, error });
const AGENT_DISABLED = "This provider is turned off in settings.";

/**
 * 当前 run 结束时,让队列里最早的一条开始:生成它的用户消息条目(这时才分配 ordinal,
 * 时间线顺序才对)并发起 provider-turn.start。纯函数,与 run 的终态事件放进同一个事务。
 * `ordinalFloor`:调用方在同一事务里还要写的条目会占用的下一个 ordinal。
 */
export function promoteNextQueued(
  state: ThreadProjection,
  finishingRunId: string,
  now: string,
  ordinalFloor = 1,
): { events: DomainEvent[]; effects: EffectRequest[] } | null {
  const next = state.runs
    .filter((run) => run.status === "queued" && run.id !== finishingRunId)
    .sort((a, b) => a.ordinal - b.ordinal)[0];
  if (next === undefined) return null;
  const { queuedText, queuedAttachments, ...started } = next;
  const ordinal = Math.max(Math.max(0, ...state.turnItems.map((i) => i.ordinal)) + 1, ordinalFloor);
  return {
    events: [
      {
        type: "turn-item.updated",
        threadId: next.threadId,
        occurredAt: now,
        payload: {
          id: next.userItemId,
          threadId: next.threadId,
          runId: next.id,
          ordinal,
          type: "user_message",
          status: "completed",
          text: queuedText ?? "",
          ...(queuedAttachments === undefined ? {} : { attachments: queuedAttachments }),
          tool: null,
          updatedAt: now,
        },
      },
      {
        type: "run.updated",
        threadId: next.threadId,
        occurredAt: now,
        payload: { ...started, status: "starting" },
      },
    ],
    effects: [{ type: "provider-turn.start", runId: next.id }],
  };
}

/** 侧栏的"最近一次 run":排队中和排队时被取消的不算(与 loadShell 一致)。 */
export const latestVisibleRun = (runs: ReadonlyArray<Run>): Run | null =>
  runs
    .filter(isShellVisibleRun)
    .reduce<Run | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );

/** 线程在收纳状态时,取消收纳后的样子(记下时刻,算作一次活动);否则原样。 */
function unsettledThread(state: ThreadProjection, now: string): Thread {
  if (state.thread.settledAt === undefined) return state.thread;
  const { settledAt: _settledAt, ...thread } = state.thread;
  return { ...thread, unsettledAt: now };
}

/** 线程在收纳状态时,产生"取消收纳"事件;否则没有事件。 */
function unsettleEvents(state: ThreadProjection, now: string): DomainEvent[] {
  if (state.thread.settledAt === undefined) return [];
  const thread = unsettledThread(state, now);
  return [{ type: "thread.unsettled", threadId: thread.id, occurredAt: now, payload: thread }];
}

/** 标题自动生成的状态(进行中、上次的错误)从线程上去掉。 */
function withoutTitleState(thread: Thread): Thread {
  const { titleRegeneration: _regeneration, titleError: _error, ...rest } = thread;
  return rest;
}

function titleChanged(thread: Thread, now: string): DomainEvent {
  return { type: "thread.titleChanged", threadId: thread.id, occurredAt: now, payload: thread };
}

function runUpdated(run: Run, now: string): DomainEvent {
  return { type: "run.updated", threadId: run.threadId, occurredAt: now, payload: run };
}

/** 纯函数:不读库、不取时间、不生成 id。 */
export function decide(
  state: ThreadProjection | null,
  command: Command,
  ctx: DecideContext,
): Decision {
  switch (command.type) {
    case "thread.create": {
      if (state !== null) return reject("Thread already exists.");
      if (ctx.project === null) return reject("Unknown project.");
      if (command.worktree === true && !ctx.project.isGit)
        return reject("A worktree needs a Git project.");
      if (ctx.agentId === null) return reject("Unknown agent.");
      if (ctx.agentDisabled === true) return reject(AGENT_DISABLED);
      const modelId = command.modelId?.trim();
      if (modelId !== undefined && !validModelId(modelId)) return reject("Invalid model.");
      const thinkingLevel = command.thinkingLevel?.trim();
      if (thinkingLevel !== undefined && !validThinkingLevel(thinkingLevel))
        return reject("Invalid thinking level.");
      const worktree =
        command.worktree === true
          ? worktreeFor(ctx.worktreeRoot, ctx.project, command.threadId)
          : null;
      const thread = {
        id: command.threadId,
        projectId: ctx.project.id,
        title: command.title,
        ...(command.titleRenamed === true ? { titleRenamed: true } : {}),
        cwd:
          worktree !== null
            ? join(worktree.path, (ctx.worktreeSubdir ?? "").replace(/\/+$/, ""))
            : isScratchProject(ctx.project)
              ? scratchFolderFor(ctx.project, command.threadId, ctx.now)
              : ctx.project.rootPath,
        createdAt: ctx.now,
        updatedAt: ctx.now,
        ...(worktree === null ? {} : { worktree }),
        ...(ctx.agentId === undefined ? {} : { agentId: ctx.agentId }),
        ...(modelId === undefined ? {} : { modelId }),
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      };
      return {
        ok: true,
        effects: [],
        events: [
          { type: "thread.created", threadId: thread.id, occurredAt: ctx.now, payload: thread },
        ],
      };
    }

    case "message.dispatch": {
      if (state === null) return reject("Unknown thread.");
      if (command.text.trim() === "") return reject("Empty message.");
      const attachments = ctx.attachments ?? [];
      if (command.attachments !== undefined && command.attachments.length > 0) {
        if (command.attachments.length > MAX_ATTACHMENTS) return reject("Too many attachments.");
        if (ctx.attachmentError !== undefined) return reject(ctx.attachmentError);
        if (ctx.attachments === undefined) return reject("Attachments are not supported.");
        if (ctx.imagesBlocked === true) return reject("This model does not accept images.");
      }
      if (
        state.runs.some((run) => run.id === command.runId || run.userItemId === command.itemId) ||
        state.turnItems.some((item) => item.id === command.itemId)
      )
        return reject("Run or item id already exists.");
      // 收纳的线程来了新消息:先取回,再照常排队或开始
      const unsettle = unsettleEvents(state, ctx.now);
      // 线程里已有活跃或排队的 run:这条消息排队,轮到它时才生成用户消息条目
      const busy = state.runs.some(
        (run) => isActiveRunStatus(run.status) || run.status === "queued",
      );
      if (busy) {
        if (state.runs.filter((run) => run.status === "queued").length >= MAX_QUEUED_RUNS)
          return reject("The queue is full.");
        const queued: Run = {
          id: command.runId,
          threadId: state.thread.id,
          ordinal: state.runs.length + 1,
          status: "queued",
          userItemId: command.itemId,
          stopRequested: false,
          startedAt: null,
          completedAt: null,
          error: null,
          queuedText: command.text,
          ...(attachments.length === 0 ? {} : { queuedAttachments: attachments }),
        };
        return {
          ok: true,
          events: [
            ...unsettle,
            {
              type: "run.created",
              threadId: queued.threadId,
              occurredAt: ctx.now,
              payload: queued,
            },
          ],
          effects: [],
        };
      }
      const run: Run = {
        id: command.runId,
        threadId: state.thread.id,
        ordinal: state.runs.length + 1,
        status: "starting",
        userItemId: command.itemId,
        stopRequested: false,
        startedAt: null,
        completedAt: null,
        error: null,
      };
      const item = {
        id: command.itemId,
        threadId: state.thread.id,
        runId: run.id,
        ordinal: Math.max(0, ...state.turnItems.map((i) => i.ordinal)) + 1,
        type: "user_message" as const,
        status: "completed" as const,
        text: command.text,
        ...(attachments.length === 0 ? {} : { attachments }),
        tool: null,
        updatedAt: ctx.now,
      };
      // 线程的第一条消息:标题先用消息开头顶着,同时让便宜的模型起一个真正的标题(用户自己定过的不动)
      const titling =
        ctx.autoTitle === true &&
        state.runs.length === 0 &&
        state.thread.titleRenamed !== true &&
        state.thread.titleRegeneration === undefined;
      const title: DomainEvent[] = titling
        ? [
            titleChanged(
              {
                ...withoutTitleState(unsettledThread(state, ctx.now)),
                title: seedTitle(command.text) ?? state.thread.title,
                titleRegeneration: { requestId: command.commandId, startedAt: ctx.now },
              },
              ctx.now,
            ),
          ]
        : [];
      return {
        ok: true,
        events: [
          ...unsettle,
          ...title,
          { type: "run.created", threadId: run.threadId, occurredAt: ctx.now, payload: run },
          { type: "turn-item.updated", threadId: run.threadId, occurredAt: ctx.now, payload: item },
        ],
        effects: [
          { type: "provider-turn.start", runId: run.id },
          ...(titling
            ? [
                {
                  type: "thread.title.generate" as const,
                  requestId: command.commandId,
                  mode: "initial" as const,
                },
              ]
            : []),
        ],
      };
    }

    case "thread.settle": {
      if (state === null) return reject("Unknown thread.");
      if (state.runs.some((run) => isActiveRunStatus(run.status) || run.status === "queued"))
        return reject("Stop the run and clear the queue first.");
      if (state.thread.settledAt !== undefined) return { ok: true, events: [], effects: [] };
      if (
        command.ifIdleBefore !== undefined &&
        threadActivityAt(state.thread, latestVisibleRun(state.runs)) >= command.ifIdleBefore
      )
        return reject("The thread was active again.");
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.settled",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...state.thread, settledAt: ctx.now },
          },
        ],
      };
    }

    case "thread.unsettle": {
      if (state === null) return reject("Unknown thread.");
      return { ok: true, effects: [], events: unsettleEvents(state, ctx.now) };
    }

    case "thread.rename": {
      if (state === null) return reject("Unknown thread.");
      const title = clipGraphemes(
        command.title.replace(/\s+/g, " ").trim(),
        MAX_THREAD_TITLE_CHARS,
      ).text.trim();
      if (title === "") return reject("The title cannot be empty.");
      const thread = state.thread;
      if (
        thread.title === title &&
        thread.titleRenamed === true &&
        thread.titleRegeneration === undefined &&
        thread.titleError === undefined
      )
        return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        effects: [],
        // 正在进行的自动生成:还没开始的作废;已经在跑的,回来时 requestId 对不上,也不会生效
        cancelEffectTypes: ["thread.title.generate"],
        events: [
          titleChanged({ ...withoutTitleState(thread), title, titleRenamed: true }, ctx.now),
        ],
      };
    }

    case "thread.regenerateTitle": {
      if (state === null) return reject("Unknown thread.");
      if (state.runs.length === 0) return reject("Send a message first.");
      const running = state.thread.titleRegeneration;
      if (
        running !== undefined &&
        Date.parse(ctx.now) - Date.parse(running.startedAt) < TITLE_GENERATION_STALE_MS
      )
        return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        cancelEffectTypes: ["thread.title.generate"],
        events: [
          titleChanged(
            {
              ...withoutTitleState(state.thread),
              titleRegeneration: { requestId: command.commandId, startedAt: ctx.now },
            },
            ctx.now,
          ),
        ],
        effects: [
          { type: "thread.title.generate", requestId: command.commandId, mode: "regenerate" },
        ],
      };
    }

    case "thread.setAgent": {
      if (state === null) return reject("Unknown thread.");
      if (ctx.agentId === null) return reject("Unknown agent.");
      if (ctx.agentDisabled === true) return reject(AGENT_DISABLED);
      // 没有 agent 的概念(测试)时用命令里的 id;否则以服务端确认过的为准
      const agentId = ctx.agentId ?? command.agentId;
      const modelId = command.modelId?.trim();
      if (modelId !== undefined && !validModelId(modelId)) return reject("Invalid model.");
      // 有回合在跑也行:在跑的回合继续用旧 agent,下一个回合开始前才换(ensure 发现会话的 agent 不对就重开)
      if (state.thread.agentId === agentId && modelId === undefined)
        return { ok: true, events: [], effects: [] };
      const { modelId: _previous, thinkingLevel: _level, ...thread } = state.thread;
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.agentChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...thread, agentId, ...(modelId === undefined ? {} : { modelId }) },
          },
        ],
      };
    }

    case "thread.setModel": {
      if (state === null) return reject("Unknown thread.");
      const modelId = command.modelId.trim();
      if (!validModelId(modelId)) return reject("Invalid model.");
      if (state.thread.modelId === modelId) return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.modelChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...state.thread, modelId },
          },
        ],
      };
    }

    case "thread.setThinkingLevel": {
      if (state === null) return reject("Unknown thread.");
      const level = command.thinkingLevel?.trim() ?? null;
      if (level !== null && !validThinkingLevel(level)) return reject("Invalid thinking level.");
      if ((state.thread.thinkingLevel ?? null) === level)
        return { ok: true, events: [], effects: [] };
      const { thinkingLevel: _previous, ...thread } = state.thread;
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.thinkingLevelChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...thread, ...(level === null ? {} : { thinkingLevel: level }) },
          },
        ],
      };
    }

    case "thread.delete": {
      if (state === null) return reject("Unknown thread.");
      if (state.runs.some((run) => isActiveRunStatus(run.status) || run.status === "queued"))
        return reject("Stop the run and clear the queue first.");
      return {
        ok: true,
        events: [
          {
            type: "thread.deleted",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { id: state.thread.id },
          },
        ],
        // 线程的数据随事件一起消失;worktree、检查点 ref、agent 会话由这条善后副作用处理
        effects: [
          {
            type: "thread.cleanup",
            threadId: state.thread.id,
            projectId: state.thread.projectId,
            discardWorktree: command.discardWorktree,
            ...(state.thread.worktree === undefined ? {} : { worktree: state.thread.worktree }),
          },
        ],
      };
    }

    case "run.interrupt": {
      if (state === null) return reject("Unknown thread.");
      const run = state.runs.find((r) => r.id === command.runId);
      // 排队中:取消它,不会开始
      if (run?.status === "queued") {
        const { queuedText: _text, queuedAttachments: _attachments, ...rest } = run;
        return {
          ok: true,
          effects: [],
          events: [runUpdated({ ...rest, status: "cancelled", completedAt: ctx.now }, ctx.now)],
        };
      }
      // 幂等:没什么可停的
      if (run === undefined || !isActiveRunStatus(run.status) || run.stopRequested)
        return { ok: true, events: [], effects: [] };
      // 还没送到 provider:直接结束,并取消那条副作用;队列里的下一条接着开始
      if (run.status === "starting") {
        const next = promoteNextQueued(state, run.id, ctx.now);
        return {
          ok: true,
          effects: next?.effects ?? [],
          cancelEffectTypes: ["provider-turn.start"],
          events: [
            runUpdated({ ...run, status: "interrupted", completedAt: ctx.now }, ctx.now),
            ...(next?.events ?? []),
          ],
        };
      }
      // 已送达:只记 stopRequested,终态由 provider 确认后经 ingestor 写入
      return {
        ok: true,
        events: [runUpdated({ ...run, stopRequested: true }, ctx.now)],
        effects: [{ type: "provider-turn.interrupt", runId: run.id }],
      };
    }

    case "runtime-request.respond": {
      if (state === null) return reject("Unknown thread.");
      const request = state.runtimeRequests.find((r) => r.id === command.requestId);
      if (request === undefined || request.status !== "pending")
        return reject("Request is not pending.");
      if (!request.options.some((o) => o.optionId === command.optionId))
        return reject("Unknown option.");
      const run = state.runs.find((r) => r.id === request.runId);
      if (run === undefined) return reject("Unknown run.");
      return {
        ok: true,
        events: [
          {
            type: "runtime-request.updated",
            threadId: request.threadId,
            occurredAt: ctx.now,
            payload: { ...request, status: "resolved", selectedOptionId: command.optionId },
          },
          runUpdated({ ...run, status: "running" }, ctx.now),
        ],
        effects: [
          { type: "runtime-request.respond", requestId: request.id, optionId: command.optionId },
        ],
      };
    }
  }
}
