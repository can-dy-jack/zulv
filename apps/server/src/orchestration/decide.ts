import { join, relative } from "node:path";
import {
  type MessageRef,
  DEFAULT_RUNTIME_MODE,
  MAX_ATTACHMENTS,
  MAX_IMAGES,
  MAX_COMPACT_INSTRUCTIONS_CHARS,
  MAX_QUEUED_RUNS,
  MAX_THREAD_TITLE_CHARS,
  QUESTION_SUBMIT_OPTION,
  defaultWorktreeBranch,
  isActiveRunStatus,
  isInlineImage,
  isScratchProject,
  isValidBranchName,
  isShellVisibleRun,
  threadActivityAt,
  usedAgentsFromRuns,
  type Attachment,
  type Command,
  type DomainEvent,
  type EffectRequest,
  type EffectType,
  type MessageParams,
  type Project,
  type Run,
  type RuntimeAnswer,
  type RuntimeQuestion,
  type ServerMessageKey,
  type Thread,
  type ThreadProjection,
  type ThreadWorktree,
  type TurnItem,
  isCompactRun,
} from "@zulv/contracts";
import { messageText, ref } from "../messages.ts";
import { clipGraphemes, seedTitle } from "../threads/threadTitle.ts";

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
  /** `thread.create` 带 `reuseWorktree` 时,服务端已经核实过的那个 worktree(路径、实际分支、合并目标)。 */
  readonly reusedWorktree?: ThreadWorktree | undefined;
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
  /** 线程当前的 agent 支持目标模式:`/goal` 消息的 run 一建就记下目标。 */
  readonly goalSupported?: boolean | undefined;
  /** 线程的第一条消息之后自动起标题(服务端装了标题生成器才开;测试默认不开,免得碰外部命令)。 */
  readonly autoTitle?: boolean | undefined;
  /**
   * `thread.fork`:源线程的投影(不存在为 null),和给复制过来的 run、条目、附件分配新 id 的函数
   * (sink 生成并记下映射,同一个旧 id 总是得到同一个新 id;decide 自己不生成 id)。
   */
  readonly fork?: {
    readonly source: ThreadProjection | null;
    readonly newId: (oldId: string) => string;
  };
}

/** 线程的 worktree:路径与分支名只由 threadId 决定,所以重复创建是幂等的。 */
export function worktreeFor(
  root: string,
  project: Project,
  threadId: string,
  options: {
    readonly branchName?: string | undefined;
    readonly baseBranch?: string | undefined;
  } = {},
) {
  return {
    path: join(root, project.id.slice(0, 8), threadId),
    branch: options.branchName ?? defaultWorktreeBranch(threadId),
    ...(options.baseBranch === undefined ? {} : { baseBranch: options.baseBranch }),
  };
}

/** "无项目"线程各有一个子目录:按创建日期和 threadId 命名,只由命令决定,重复创建也幂等。 */
export function scratchFolderFor(project: Project, threadId: string, now: string): string {
  return join(project.rootPath, `${now.slice(0, 10)}-${threadId.slice(0, 8)}`);
}

const MAX_MODEL_ID_LENGTH = 512;
const validModelId = (modelId: string): boolean =>
  modelId !== "" && modelId.length <= MAX_MODEL_ID_LENGTH;
const MAX_CONTEXT_WINDOW = 100_000_000;
const validContextWindow = (tokens: number): boolean =>
  Number.isInteger(tokens) && tokens >= 1000 && tokens <= MAX_CONTEXT_WINDOW;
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
  const { queuedText, queuedAttachments, steering: _steering, ...started } = next;
  const ordinal = Math.max(Math.max(0, ...state.turnItems.map((i) => i.ordinal)) + 1, ordinalFloor);
  return {
    events: [
      {
        type: "turn-item.updated",
        threadId: next.threadId,
        occurredAt: now,
        payload: isCompactRun(next)
          ? compactionItem(next, ordinal, now)
          : {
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

/**
 * Stop hook 要求续轮(design.md §2.1):在结束当前 run 的同一个事务里开一个新 run。先以 queued 建出来、
 * 再改成 starting,这样通知检测把它当成"马上接着跑",不为刚结束的那个 run 弹完成通知。
 * `created` 要排在结束当前 run 的事件之前,`events` 排在之后。调用方保证队列里没有用户的消息。
 */
export function startContinuation(
  state: ThreadProjection,
  input: {
    readonly runId: string;
    readonly prompt: string;
    readonly depth: number;
    readonly message: { readonly key: ServerMessageKey; readonly params?: MessageParams };
    readonly text: string;
    readonly now: string;
    readonly ordinalFloor?: number;
  },
): { created: DomainEvent; events: DomainEvent[]; effects: EffectRequest[] } {
  const run: Run = {
    id: input.runId,
    threadId: state.thread.id,
    ordinal: state.runs.length + 1,
    status: "queued",
    userItemId: `${input.runId}:hook`,
    stopRequested: false,
    startedAt: null,
    completedAt: null,
    error: null,
    origin: "hook",
    hookPrompt: input.prompt,
    hookDepth: input.depth,
  };
  const ordinal = Math.max(
    Math.max(0, ...state.turnItems.map((item) => item.ordinal)) + 1,
    input.ordinalFloor ?? 1,
  );
  return {
    created: { type: "run.created", threadId: run.threadId, occurredAt: input.now, payload: run },
    events: [
      {
        type: "turn-item.updated",
        threadId: run.threadId,
        occurredAt: input.now,
        payload: {
          id: run.userItemId,
          threadId: run.threadId,
          runId: run.id,
          ordinal,
          type: "notice",
          status: "completed",
          text: input.text,
          message: input.message,
          tool: null,
          updatedAt: input.now,
        },
      },
      {
        type: "run.updated",
        threadId: run.threadId,
        occurredAt: input.now,
        payload: { ...run, status: "starting" },
      },
    ],
    effects: [{ type: "provider-turn.start", runId: run.id }],
  };
}

/**
 * 压缩 run 的条目(轮到它开始时生成):还在进行,`mode` 先按兜底记,agent 能自己压缩时由 ingestor 改成 native。
 * 文字留空,摘要之后写进来。
 */
export function compactionItem(run: Run, ordinal: number, now: string): TurnItem {
  return {
    id: run.userItemId,
    threadId: run.threadId,
    runId: run.id,
    ordinal,
    type: "compaction",
    status: "running",
    text: "",
    compaction: { trigger: run.compactTrigger ?? "manual", mode: "fallback" },
    tool: null,
    updatedAt: now,
  };
}

/** 线程里有可以压缩的内容:至少有一个已完成、不是压缩的回合。 */
export const hasCompactableHistory = (state: ThreadProjection): boolean =>
  state.runs.some((run) => run.status === "completed" && !isCompactRun(run));

/** 已经有排队中或进行中的压缩。 */
export const compactionPending = (state: ThreadProjection, exceptRunId?: string): boolean =>
  state.runs.some(
    (run) =>
      run.id !== exceptRunId &&
      isCompactRun(run) &&
      (run.status === "queued" || isActiveRunStatus(run.status)),
  );

/** 线程里能接插话的回合:正在跑(或在等审批)、会话支持插话、没在停止、不是压缩。没有就是 undefined。 */
export const steerTarget = (state: ThreadProjection): Run | undefined =>
  state.runs.find(
    (run) =>
      (run.status === "running" || run.status === "waiting") &&
      run.steerable === true &&
      !run.stopRequested &&
      !isCompactRun(run),
  );

const BEING_DELIVERED = "This message is being delivered.";

/**
 * 回合结束时要不要由 zulv 自动压缩(只对不会自己压缩的 agent):这个回合正常完成、不是压缩、
 * 用量已知且达到阈值、没有别的压缩在排队。纯函数,ingestor 在结束 run 的同一个事务里调用。
 */
export function autoCompactionAfter(
  state: ThreadProjection,
  finishing: Pick<Run, "id" | "kind">,
  status: string,
  percent: number,
): boolean {
  const context = state.thread.context;
  if (percent <= 0 || status !== "completed" || isCompactRun(finishing)) return false;
  if (context === undefined || context.autoCompacts || context.size === null || context.size <= 0)
    return false;
  if ((context.used / context.size) * 100 < percent) return false;
  return !compactionPending(state, finishing.id);
}

/** 新建一个立刻开始的压缩 run(及其条目);ids 由调用方给。 */
export function startCompaction(
  state: ThreadProjection,
  input: {
    readonly runId: string;
    readonly itemId: string;
    readonly trigger: "manual" | "auto";
    readonly now: string;
    readonly ordinalFloor?: number;
    readonly instructions?: string | undefined;
  },
): { events: DomainEvent[]; effects: EffectRequest[]; run: Run } {
  const run: Run = {
    id: input.runId,
    threadId: state.thread.id,
    ordinal: state.runs.length + 1,
    status: "starting",
    userItemId: input.itemId,
    stopRequested: false,
    startedAt: null,
    completedAt: null,
    error: null,
    kind: "compact",
    compactTrigger: input.trigger,
    ...(input.instructions ? { compactInstructions: input.instructions } : {}),
  };
  const ordinal = Math.max(
    Math.max(0, ...state.turnItems.map((i) => i.ordinal)) + 1,
    input.ordinalFloor ?? 1,
  );
  return {
    run,
    events: [
      { type: "run.created", threadId: run.threadId, occurredAt: input.now, payload: run },
      {
        type: "turn-item.updated",
        threadId: run.threadId,
        occurredAt: input.now,
        payload: compactionItem(run, ordinal, input.now),
      },
    ],
    effects: [{ type: "provider-turn.start", runId: run.id }],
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

/** 去掉置顶。 */
/** 回答必须对得上请求里的问题:题目存在、选项存在、单选最多一个,必答题不能空着。没问题返回 null。 */
function answersProblem(
  questions: ReadonlyArray<RuntimeQuestion>,
  answers: ReadonlyArray<RuntimeAnswer>,
): string | null {
  const byKey = new Map(questions.map((question) => [question.key, question]));
  const seen = new Set<string>();
  for (const answer of answers) {
    const question = byKey.get(answer.key);
    if (question === undefined || seen.has(answer.key)) return "Unknown question.";
    seen.add(answer.key);
    const values = new Set(question.options.map((option) => option.value));
    if (answer.values.some((value) => !values.has(value))) return "Unknown answer option.";
    if (question.kind !== "multi" && answer.values.length > 1) return "Too many answers.";
  }
  for (const question of questions) {
    if (question.required !== true) continue;
    const answer = answers.find((candidate) => candidate.key === question.key);
    const filled =
      answer !== undefined && (answer.values.length > 0 || (answer.other ?? "").trim() !== "");
    if (!filled) return "Missing answer.";
  }
  return null;
}

function withoutPin(thread: Thread): Thread {
  const { pinnedAt: _pinnedAt, ...rest } = thread;
  return rest;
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

/** 第一条消息信息量太低(太短、只有附件),只靠它起的标题不可信。 */
const WEAK_FIRST_MESSAGE_CHARS = 24;

/**
 * 第一个回合正常结束后,要不要用"用户消息 + 助手回复"补起一次标题:用户没自己定过标题、没有正在进行的生成,
 * 并且第一条消息信息量太低或上次生成失败了。返回要追加的事件和副作用;不需要就返回 null。纯函数。
 */
export function refineTitleAfterFirstRun(
  state: ThreadProjection,
  finishing: Pick<Run, "id" | "ordinal" | "kind">,
  status: string,
  now: string,
): { events: DomainEvent[]; effects: EffectRequest[] } | null {
  const { thread } = state;
  if (status !== "completed" || finishing.ordinal !== 1 || isCompactRun(finishing)) return null;
  if (thread.titleRenamed === true || thread.titleRegeneration !== undefined) return null;
  const first = state.turnItems.find((item) => item.type === "user_message");
  const weak = first === undefined || first.text.trim().length < WEAK_FIRST_MESSAGE_CHARS;
  if (!weak && thread.titleError === undefined) return null;
  const requestId = `refine-${finishing.id}`;
  return {
    events: [
      titleChanged(
        { ...withoutTitleState(thread), titleRegeneration: { requestId, startedAt: now } },
        now,
      ),
    ],
    effects: [{ type: "thread.title.generate", requestId, mode: "regenerate" }],
  };
}

function runUpdated(run: Run, now: string): DomainEvent {
  return { type: "run.updated", threadId: run.threadId, occurredAt: now, payload: run };
}

/**
 * 立刻开始一条消息的 run:run.created + 用户消息条目 + provider-turn.start;线程的第一条消息还会自动起标题。
 * `message.dispatch` 和 `thread.rewind`(在截断后的状态上)共用。收纳的线程由调用方先取回。
 */
/** `/goal` 后面这些词是结束目标,不是目标原文。 */
const GOAL_ENDS: ReadonlySet<string> = new Set([
  "clear",
  "pause",
  "stop",
  "off",
  "reset",
  "none",
  "cancel",
]);

/**
 * 按消息文字先记下的目标:agent 会话建好要几秒,目标栏不能等它。适配器开回合时按 agent 的认法纠正。
 * `/goal resume` 沿用上一次的原文。
 */
function goalFields(state: ThreadProjection, text: string): Pick<Run, "goal"> {
  const argument = /^\/goal(?:\s+([\s\S]*))?$/.exec(text.trim())?.[1]?.trim() ?? "";
  if (argument === "") return {};
  const word = argument.toLowerCase();
  if (GOAL_ENDS.has(word)) return { goal: { objective: "", dropped: true } };
  if (word !== "resume") return { goal: { objective: argument } };
  const last = state.runs.findLast((run) => run.goal !== undefined);
  return { goal: { objective: last?.goal?.objective ?? "" } };
}

/** 时间线上关于目标的提示,带原文全文(要能复制);不知道原文时用不带名字的说法。 */
export function goalNotice(
  event: "started" | "resumed" | "paused" | "cancelled",
  objective: string,
): MessageRef {
  const text = objective.trim();
  const params = { objective: text };
  if (event === "started") return ref("run.goalStarted", params);
  if (event === "resumed") return ref("run.goalResumed", params);
  if (event === "paused")
    return text === "" ? ref("run.goalPaused") : ref("run.goalPausedNamed", params);
  return text === "" ? ref("run.goalCleared") : ref("run.goalClearedNamed", params);
}

/**
 * 不经过 agent 就停掉或取消了目标(暂停着取消,或回合还没开始):提示接在时间线末尾,挂在最后一个开始过的
 * 回合上。
 */
function goalNoticeItem(
  state: ThreadProjection,
  commandId: string,
  event: "paused" | "cancelled",
  objective: string,
  now: string,
): TurnItem | null {
  const last = state.turnItems.reduce<TurnItem | undefined>(
    (found, item) => (found === undefined || item.ordinal > found.ordinal ? item : found),
    undefined,
  );
  if (last === undefined) return null;
  const message = goalNotice(event, objective);
  return {
    id: `goal:${commandId}`,
    threadId: state.thread.id,
    runId: last.runId,
    ordinal: last.ordinal + 1,
    type: "notice",
    status: "completed",
    text: messageText(message),
    message,
    tool: null,
    updatedAt: now,
  };
}

function startMessageRun(
  state: ThreadProjection,
  input: {
    readonly commandId: string;
    readonly runId: string;
    readonly itemId: string;
    readonly text: string;
    readonly attachments: ReadonlyArray<Attachment>;
    readonly now: string;
    readonly autoTitle: boolean;
    readonly rewind?: Run["rewind"];
    readonly goalSupported?: boolean | undefined;
  },
): { events: DomainEvent[]; effects: EffectRequest[] } {
  const { now } = input;
  const run: Run = {
    id: input.runId,
    threadId: state.thread.id,
    ordinal: state.runs.length + 1,
    status: "starting",
    userItemId: input.itemId,
    stopRequested: false,
    startedAt: null,
    completedAt: null,
    error: null,
    ...(input.rewind === undefined ? {} : { rewind: input.rewind }),
    ...(input.goalSupported === true ? goalFields(state, input.text) : {}),
  };
  const item: TurnItem = {
    id: input.itemId,
    threadId: state.thread.id,
    runId: run.id,
    ordinal: Math.max(0, ...state.turnItems.map((i) => i.ordinal)) + 1,
    type: "user_message",
    status: "completed",
    text: input.text,
    ...(input.attachments.length === 0 ? {} : { attachments: input.attachments }),
    tool: null,
    updatedAt: now,
  };
  // 线程的第一条消息:标题先用消息开头顶着,同时让便宜的模型起一个真正的标题(用户自己定过的不动)
  const titling =
    input.autoTitle &&
    state.runs.length === 0 &&
    state.thread.titleRenamed !== true &&
    state.thread.titleRegeneration === undefined;
  // 发了新消息,上一轮的下一步建议就作废了
  const { promptSuggestion: staleSuggestion, ...bareThread } = state.thread;
  const bare: ThreadProjection = { ...state, thread: bareThread };
  const title: DomainEvent[] = titling
    ? [
        titleChanged(
          {
            ...withoutTitleState(unsettledThread(bare, now)),
            title: seedTitle(input.text) ?? state.thread.title,
            titleRegeneration: { requestId: input.commandId, startedAt: now, mode: "initial" },
          },
          now,
        ),
      ]
    : staleSuggestion === undefined
      ? []
      : [
          {
            type: "thread.promptSuggestionChanged",
            threadId: state.thread.id,
            occurredAt: now,
            payload: unsettledThread(bare, now),
          },
        ];
  return {
    events: [
      ...title,
      { type: "run.created", threadId: run.threadId, occurredAt: now, payload: run },
      { type: "turn-item.updated", threadId: run.threadId, occurredAt: now, payload: item },
    ],
    effects: [
      { type: "provider-turn.start", runId: run.id },
      ...(titling
        ? [
            {
              type: "thread.title.generate" as const,
              requestId: input.commandId,
              mode: "initial" as const,
            },
          ]
        : []),
    ],
  };
}

const sameAttachments = (
  a: ReadonlyArray<Attachment> | undefined,
  b: ReadonlyArray<Attachment> | undefined,
): boolean => (a ?? []).map((x) => x.id).join() === (b ?? []).map((x) => x.id).join();

/** 结束了的 run(不会再有新条目):分支只能复制到这样的回合为止。 */
const isFinishedRun = (run: Run): boolean =>
  run.status === "completed" || run.status === "failed" || run.status === "interrupted";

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
      if (
        command.worktree !== true &&
        (command.baseBranch !== undefined || command.branchName !== undefined)
      )
        return reject("A base branch or branch name needs a worktree.");
      if (command.baseBranch !== undefined && !isValidBranchName(command.baseBranch))
        return reject("Invalid base branch.");
      if (command.reuseWorktree !== undefined) {
        if (command.worktree !== true) return reject("Reusing a worktree needs a worktree.");
        if (command.branchName !== undefined)
          return reject("A reused worktree keeps its own branch.");
        if (ctx.reusedWorktree === undefined) return reject("Unknown worktree.");
      }
      if (command.branchName !== undefined && !isValidBranchName(command.branchName))
        return reject("Invalid branch name.");
      if (ctx.agentId === null) return reject("Unknown agent.");
      if (ctx.agentDisabled === true) return reject(AGENT_DISABLED);
      const modelId = command.modelId?.trim();
      if (modelId !== undefined && !validModelId(modelId)) return reject("Invalid model.");
      const thinkingLevel = command.thinkingLevel?.trim();
      if (thinkingLevel !== undefined && !validThinkingLevel(thinkingLevel))
        return reject("Invalid thinking level.");
      if (command.contextWindow !== undefined && !validContextWindow(command.contextWindow))
        return reject("Invalid context size.");
      const speed = command.speed?.trim();
      if (speed !== undefined && !validThinkingLevel(speed)) return reject("Invalid speed.");
      const worktree =
        command.reuseWorktree !== undefined
          ? (ctx.reusedWorktree ?? null)
          : command.worktree === true
            ? worktreeFor(ctx.worktreeRoot, ctx.project, command.threadId, {
                branchName: command.branchName,
                baseBranch: command.baseBranch,
              })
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
        ...(command.parallelGroup === undefined ? {} : { parallelGroup: command.parallelGroup }),
        ...(ctx.agentId === undefined ? {} : { agentId: ctx.agentId }),
        ...(modelId === undefined ? {} : { modelId }),
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        ...(command.ultracode === undefined ? {} : { ultracode: command.ultracode }),
        ...(command.contextWindow === undefined ? {} : { contextWindow: command.contextWindow }),
        ...(speed === undefined ? {} : { speed }),
        // 新线程总是带着明确的权限模式(旧线程没有,不去动 agent 自己的模式)
        runtimeMode: command.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        ...(command.planMode === true ? { planMode: true } : {}),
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
        if (ctx.attachments.filter(isInlineImage).length > MAX_IMAGES)
          return reject("Too many images.");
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
          ...(ctx.goalSupported === true ? goalFields(state, command.text) : {}),
        };
        // 要插话、当前回合也接得住:排着队的同时试着送进去,送不进去就照常排队
        const steer = command.steer === true && steerTarget(state) !== undefined;
        return {
          ok: true,
          events: [
            ...unsettle,
            {
              type: "run.created",
              threadId: queued.threadId,
              occurredAt: ctx.now,
              payload: steer ? { ...queued, steering: true } : queued,
            },
          ],
          effects: steer ? [{ type: "provider-turn.steer", runId: queued.id }] : [],
        };
      }
      const started = startMessageRun(state, {
        commandId: command.commandId,
        runId: command.runId,
        itemId: command.itemId,
        text: command.text,
        attachments,
        now: ctx.now,
        autoTitle: ctx.autoTitle === true,
        goalSupported: ctx.goalSupported,
      });
      return { ok: true, events: [...unsettle, ...started.events], effects: started.effects };
    }

    case "thread.rewind": {
      if (state === null) return reject("Unknown thread.");
      if (state.runs.some((run) => isActiveRunStatus(run.status) || run.status === "queued"))
        return reject("Stop the run and clear the queue first.");
      const target = state.runs.find((run) => run.id === command.fromRunId);
      const original =
        target === undefined
          ? undefined
          : state.turnItems.find((item) => item.id === target.userItemId);
      if (target === undefined || isCompactRun(target) || original?.type !== "user_message")
        return reject("This turn cannot be rewound.");
      let attachments = original.attachments ?? [];
      if (command.attachments !== undefined) {
        if (command.attachments.length > MAX_ATTACHMENTS) return reject("Too many attachments.");
        if (command.attachments.length > 0) {
          if (ctx.attachmentError !== undefined) return reject(ctx.attachmentError);
          if (ctx.attachments === undefined) return reject("Attachments are not supported.");
          if (ctx.attachments.filter(isInlineImage).length > MAX_IMAGES)
            return reject("Too many images.");
          // 原消息里本来就有的图片不再拦:当时能发,现在原样重发
          const added = ctx.attachments.some(
            (attachment) =>
              isInlineImage(attachment) &&
              !(original.attachments ?? []).some((a) => a.id === attachment.id),
          );
          if (added && ctx.imagesBlocked === true)
            return reject("This model does not accept images.");
        }
        attachments = [...(ctx.attachments ?? [])];
      }
      const text = command.text ?? original.text;
      if (text.trim() === "" && attachments.length === 0) return reject("Empty message.");
      if (
        state.runs.some((run) => run.id === command.runId || run.userItemId === command.itemId) ||
        state.turnItems.some((item) => item.id === command.itemId)
      )
        return reject("Run or item id already exists.");
      // 这一轮和之后的 run 都丢掉(总是末尾连续的一段,剩下的 ordinal 仍然是 1..n)
      const removed = new Set(
        state.runs.filter((run) => run.ordinal >= target.ordinal).map((run) => run.id),
      );
      // 用量属于旧会话;收纳的线程顺带取回;回退进了分支时复制过来的历史,分支点跟着前移
      const { context: _context, ...rest } = unsettledThread(state, ctx.now);
      const fork = rest.forkedFrom;
      const thread: Thread =
        fork !== undefined && fork.throughOrdinal >= target.ordinal
          ? { ...rest, forkedFrom: { ...fork, throughOrdinal: target.ordinal - 1 } }
          : rest;
      const truncated: ThreadProjection = {
        thread,
        runs: state.runs.filter((run) => !removed.has(run.id)),
        turnItems: state.turnItems.filter((item) => !removed.has(item.runId)),
        runtimeRequests: state.runtimeRequests.filter((request) => !removed.has(request.runId)),
        checkpoints: state.checkpoints.filter((checkpoint) => !removed.has(checkpoint.runId)),
      };
      const edited =
        (command.text !== undefined && command.text !== original.text) ||
        (command.attachments !== undefined &&
          !sameAttachments(command.attachments, original.attachments));
      const started = startMessageRun(truncated, {
        commandId: command.commandId,
        runId: command.runId,
        itemId: command.itemId,
        text,
        attachments,
        now: ctx.now,
        // 原样重发第一条消息不必重新起标题;编辑过才起
        autoTitle: ctx.autoTitle === true && edited,
        rewind: edited ? "edit" : "regenerate",
        goalSupported: ctx.goalSupported,
      });
      const usedAgentIds = usedAgentsFromRuns(truncated.runs);
      return {
        ok: true,
        events: [
          {
            type: "thread.rewound",
            threadId: thread.id,
            occurredAt: ctx.now,
            payload: {
              thread,
              runIds: [...removed],
              ...(usedAgentIds.length === 0 ? {} : { usedAgentIds }),
            },
          },
          ...started.events,
        ],
        // 善后(还原文件、清检查点 ref、关会话)排在新 run 开始之前:同一线程的副作用按顺序执行
        effects: [
          {
            type: "thread.rewind",
            runId: command.runId,
            fromRunOrdinal: target.ordinal,
            restoreFiles: command.restoreFiles === true,
          },
          ...started.effects,
        ],
      };
    }

    case "thread.fork": {
      if (state !== null) return reject("Thread already exists.");
      const source = ctx.fork?.source ?? null;
      const newId = ctx.fork?.newId;
      if (source === null || newId === undefined) return reject("Unknown thread.");
      if (ctx.project === null) return reject("Unknown project.");
      let through: Run | undefined;
      if (command.throughRunId !== null) {
        through = source.runs.find((run) => run.id === command.throughRunId);
        if (through === undefined) return reject("Unknown run.");
        if (!isFinishedRun(through)) return reject("This turn has not finished yet.");
      }
      // 排队时被取消的 run 没有条目,不复制;复制过来的重新编号成 1..n
      const copied =
        through === undefined
          ? []
          : source.runs
              .filter((run) => run.ordinal <= through.ordinal && run.status !== "cancelled")
              .sort((a, b) => a.ordinal - b.ordinal);
      if (copied.some((run) => !isFinishedRun(run)))
        return reject("This turn has not finished yet.");
      const origin = source.thread;
      const threadId = command.threadId;
      const worktree =
        origin.worktree === undefined
          ? null
          : worktreeFor(ctx.worktreeRoot, ctx.project, threadId, {
              baseBranch: origin.worktree.baseBranch,
            });
      const subdir =
        origin.worktree === undefined ? "" : relative(origin.worktree.path, origin.cwd);
      const title = clipGraphemes(
        command.title.replace(/\s+/g, " ").trim() || origin.title,
        MAX_THREAD_TITLE_CHARS,
      ).text;
      const thread: Thread = {
        id: threadId,
        projectId: origin.projectId,
        title,
        ...(origin.titleRenamed === true ? { titleRenamed: true } : {}),
        cwd:
          worktree !== null
            ? subdir === ""
              ? worktree.path
              : join(worktree.path, subdir)
            : isScratchProject(ctx.project)
              ? scratchFolderFor(ctx.project, threadId, ctx.now)
              : origin.cwd,
        createdAt: ctx.now,
        updatedAt: ctx.now,
        ...(worktree === null ? {} : { worktree }),
        ...(origin.agentId === undefined ? {} : { agentId: origin.agentId }),
        ...(origin.modelId === undefined ? {} : { modelId: origin.modelId }),
        ...(origin.thinkingLevel === undefined ? {} : { thinkingLevel: origin.thinkingLevel }),
        ...(origin.ultracode === undefined ? {} : { ultracode: origin.ultracode }),
        ...(origin.contextWindow === undefined ? {} : { contextWindow: origin.contextWindow }),
        ...(origin.speed === undefined ? {} : { speed: origin.speed }),
        runtimeMode: origin.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        ...(origin.planMode === undefined ? {} : { planMode: origin.planMode }),
        forkedFrom: { threadId: origin.id, title: origin.title, throughOrdinal: copied.length },
      };
      const runIds = new Set(copied.map((run) => run.id));
      const at = { threadId, occurredAt: ctx.now };
      return {
        ok: true,
        events: [
          { type: "thread.created", ...at, payload: thread },
          ...copied.map((run, index) => {
            // 目标在源线程的 agent 会话里,分支出来的线程不带
            const {
              queuedText: _text,
              queuedAttachments: _attachments,
              goal: _goal,
              ...rest
            } = run;
            return {
              type: "run.created" as const,
              ...at,
              payload: {
                ...rest,
                id: newId(run.id),
                threadId,
                ordinal: index + 1,
                userItemId: newId(run.userItemId),
                stopRequested: false,
              },
            };
          }),
          ...source.turnItems
            .filter((item) => runIds.has(item.runId))
            .map((item) => ({
              type: "turn-item.updated" as const,
              ...at,
              payload: {
                ...item,
                id: newId(item.id),
                threadId,
                runId: newId(item.runId),
                ...(item.attachments === undefined
                  ? {}
                  : {
                      attachments: item.attachments.map((a) => ({ ...a, id: newId(a.id) })),
                    }),
              },
            })),
          ...source.checkpoints
            .filter((checkpoint) => runIds.has(checkpoint.runId))
            .map((checkpoint) => ({
              type: "checkpoint.captured" as const,
              ...at,
              payload: { ...checkpoint, runId: newId(checkpoint.runId), threadId },
            })),
        ],
        // 检查点 ref 和工作区要动 git,放到副作用里;非 Git 项目没有检查点
        effects: ctx.project.isGit
          ? [
              {
                type: "thread.fork.prepare",
                sourceThreadId: origin.id,
                refs: copied.map((run, index) => ({ from: run.ordinal, to: index + 1 })),
              },
            ]
          : [],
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
            // 收纳的线程不再置顶(自动收纳会跳过置顶的线程,这里只会是手动收纳)
            payload: { ...withoutPin(state.thread), settledAt: ctx.now },
          },
        ],
      };
    }

    case "thread.unsettle": {
      if (state === null) return reject("Unknown thread.");
      return { ok: true, effects: [], events: unsettleEvents(state, ctx.now) };
    }

    case "thread.pin": {
      if (state === null) return reject("Unknown thread.");
      if (state.thread.pinnedAt !== undefined) return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.pinned",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...unsettledThread(state, ctx.now), pinnedAt: ctx.now },
          },
        ],
      };
    }

    case "thread.unpin": {
      if (state === null) return reject("Unknown thread.");
      if (state.thread.pinnedAt === undefined) return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.unpinned",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: withoutPin(state.thread),
          },
        ],
      };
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
        // 用户起的标题也写进 agent 自己的会话记录
        effects: [{ type: "provider-session.title", threadId: thread.id }],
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
      // 强度、Ultracode、上下文大小、速度属于具体的 agent;用量属于旧会话
      const {
        modelId: _previous,
        thinkingLevel: _level,
        ultracode: _ultracode,
        contextWindow: _window,
        speed: _speed,
        context: _context,
        promptSuggestion: _suggestion,
        ...thread
      } = state.thread;
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.agentChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: {
              ...thread,
              agentId,
              ...(modelId === undefined ? {} : { modelId }),
            },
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

    case "thread.setUltracode": {
      if (state === null) return reject("Unknown thread.");
      if (state.thread.ultracode === command.ultracode)
        return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.ultracodeChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...state.thread, ultracode: command.ultracode },
          },
        ],
      };
    }

    case "thread.setRuntimeMode": {
      if (state === null) return reject("Unknown thread.");
      if (state.thread.runtimeMode === command.runtimeMode)
        return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        // 立刻应用到活着的会话:权限请求马上按新模式处理,不等下一个回合
        effects: [{ type: "provider-session.runtime-mode", threadId: state.thread.id }],
        events: [
          {
            type: "thread.runtimeModeChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...state.thread, runtimeMode: command.runtimeMode },
          },
        ],
      };
    }

    case "thread.setPlanMode": {
      if (state === null) return reject("Unknown thread.");
      if ((state.thread.planMode ?? false) === command.planMode)
        return { ok: true, events: [], effects: [] };
      return {
        ok: true,
        // 和权限模式一样立刻应用到活着的会话:回合中途开关也能让 agent 马上切过去
        effects: [{ type: "provider-session.plan-mode", threadId: state.thread.id }],
        events: [
          {
            type: "thread.planModeChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...state.thread, planMode: command.planMode },
          },
        ],
      };
    }

    case "thread.setContextWindow": {
      if (state === null) return reject("Unknown thread.");
      const size = command.contextWindow;
      if (size !== null && !validContextWindow(size)) return reject("Invalid context size.");
      if ((state.thread.contextWindow ?? null) === size)
        return { ok: true, events: [], effects: [] };
      const { contextWindow: _previous, ...thread } = state.thread;
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.contextWindowChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...thread, ...(size === null ? {} : { contextWindow: size }) },
          },
        ],
      };
    }

    case "thread.setSpeed": {
      if (state === null) return reject("Unknown thread.");
      const speed = command.speed?.trim() ?? null;
      if (speed !== null && !validThinkingLevel(speed)) return reject("Invalid speed.");
      if ((state.thread.speed ?? null) === speed) return { ok: true, events: [], effects: [] };
      const { speed: _previous, ...thread } = state.thread;
      return {
        ok: true,
        effects: [],
        events: [
          {
            type: "thread.speedChanged",
            threadId: state.thread.id,
            occurredAt: ctx.now,
            payload: { ...thread, ...(speed === null ? {} : { speed }) },
          },
        ],
      };
    }

    case "thread.compact": {
      if (state === null) return reject("Unknown thread.");
      if (!hasCompactableHistory(state)) return reject("There is nothing to compact yet.");
      if (compactionPending(state)) return reject("A compaction is already queued.");
      const instructions = command.instructions?.trim() ?? "";
      if (instructions.length > MAX_COMPACT_INSTRUCTIONS_CHARS)
        return reject("The instructions are too long.");
      if (
        state.runs.some((run) => run.id === command.runId || run.userItemId === command.itemId) ||
        state.turnItems.some((item) => item.id === command.itemId)
      )
        return reject("Run or item id already exists.");
      const unsettle = unsettleEvents(state, ctx.now);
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
          kind: "compact",
          compactTrigger: "manual",
          ...(instructions === "" ? {} : { compactInstructions: instructions }),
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
      const started = startCompaction(state, {
        runId: command.runId,
        itemId: command.itemId,
        trigger: "manual",
        now: ctx.now,
        instructions,
      });
      return { ok: true, events: [...unsettle, ...started.events], effects: started.effects };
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

    case "run.dropGoal":
    case "run.interrupt": {
      if (state === null) return reject("Unknown thread.");
      const found = state.runs.find((r) => r.id === command.runId);
      // 取消目标:先在 run 上记下,之后停止的部分和 run.interrupt 一样
      const dropping = command.type === "run.dropGoal";
      if (
        dropping &&
        (found?.goal === undefined || found.goal.dropped === true || found.status === "queued")
      )
        return { ok: true, events: [], effects: [] };
      // 跑着的回合由 agent 那边停下时报(见 ingestor 的 goal.stopped);停着的、还没开始的这里写
      const goal = found?.goal;
      const stopsHere =
        goal !== undefined &&
        goal.dropped !== true &&
        found !== undefined &&
        (found.status === "starting" || (dropping && !isActiveRunStatus(found.status)));
      const notice = stopsHere
        ? goalNoticeItem(
            state,
            command.commandId,
            dropping ? "cancelled" : "paused",
            goal.objective,
            ctx.now,
          )
        : null;
      const noticeEvents: DomainEvent[] =
        notice === null
          ? []
          : [
              {
                type: "turn-item.updated",
                threadId: notice.threadId,
                occurredAt: ctx.now,
                payload: notice,
              },
            ];
      const run =
        dropping && found?.goal !== undefined
          ? { ...found, goal: { ...found.goal, dropped: true as const } }
          : found;
      // 排队中:取消它,不会开始
      if (run?.status === "queued") {
        if (run.steering === true) return reject(BEING_DELIVERED);
        const { queuedText: _text, queuedAttachments: _attachments, ...rest } = run;
        return {
          ok: true,
          effects: [],
          events: [runUpdated({ ...rest, status: "cancelled", completedAt: ctx.now }, ctx.now)],
        };
      }
      // 幂等:没什么可停的
      if (run === undefined || !isActiveRunStatus(run.status) || run.stopRequested)
        return {
          ok: true,
          events: dropping && run !== undefined ? [runUpdated(run, ctx.now), ...noticeEvents] : [],
          effects: [],
        };
      // 还没送到 provider:直接结束,并取消那条副作用;队列里的下一条接着开始
      if (run.status === "starting") {
        const next = promoteNextQueued(state, run.id, ctx.now, (notice?.ordinal ?? 0) + 1);
        // 还没开始的压缩:它的条目也一并收尾
        const item = isCompactRun(run)
          ? state.turnItems.find((entry) => entry.id === run.userItemId)
          : undefined;
        return {
          ok: true,
          effects: next?.effects ?? [],
          cancelEffectTypes: ["provider-turn.start"],
          events: [
            ...(item === undefined || item.status !== "running"
              ? []
              : [
                  {
                    type: "turn-item.updated" as const,
                    threadId: item.threadId,
                    occurredAt: ctx.now,
                    payload: { ...item, status: "failed" as const, updatedAt: ctx.now },
                  },
                ]),
            runUpdated({ ...run, status: "interrupted", completedAt: ctx.now }, ctx.now),
            ...noticeEvents,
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

    case "run.editQueued": {
      if (state === null) return reject("Unknown thread.");
      const run = state.runs.find((r) => r.id === command.runId);
      if (run === undefined) return reject("Unknown run.");
      if (run.status !== "queued") return reject("This message has already started.");
      if (isCompactRun(run)) return reject("A queued compaction cannot be edited.");
      if (run.steering === true) return reject(BEING_DELIVERED);
      if (command.text.trim() === "") return reject("Empty message.");
      // 只能去掉原有的附件:按 id 对回服务端自己记的元数据,不信客户端给的
      const original = run.queuedAttachments ?? [];
      const keep = new Set((command.attachments ?? original).map((a) => a.id));
      if ([...keep].some((id) => !original.some((o) => o.id === id)))
        return reject("Only existing attachments can be kept.");
      const attachments = original.filter((a) => keep.has(a.id));
      if (run.queuedText === command.text && sameAttachments(original, attachments))
        return { ok: true, events: [], effects: [] };
      const { queuedAttachments: _attachments, goal: _goal, ...rest } = run;
      return {
        ok: true,
        effects: [],
        events: [
          runUpdated(
            {
              ...rest,
              ...(ctx.goalSupported === true ? goalFields(state, command.text) : {}),
              queuedText: command.text,
              ...(attachments.length === 0 ? {} : { queuedAttachments: attachments }),
            },
            ctx.now,
          ),
        ],
      };
    }

    case "run.steer": {
      if (state === null) return reject("Unknown thread.");
      const run = state.runs.find((r) => r.id === command.runId);
      if (run === undefined) return reject("Unknown run.");
      if (run.status !== "queued") return reject("This message has already started.");
      if (isCompactRun(run)) return reject("A queued compaction cannot be sent into a turn.");
      if (run.steering === true) return { ok: true, events: [], effects: [] };
      if (steerTarget(state) === undefined)
        return reject("The current turn cannot take messages right now.");
      return {
        ok: true,
        events: [runUpdated({ ...run, steering: true }, ctx.now)],
        effects: [{ type: "provider-turn.steer", runId: run.id }],
      };
    }

    case "runtime-request.respond": {
      if (state === null) return reject("Unknown thread.");
      const request = state.runtimeRequests.find((r) => r.id === command.requestId);
      if (request === undefined || request.status !== "pending")
        return reject("Request is not pending.");
      if (!request.options.some((o) => o.optionId === command.optionId))
        return reject("Unknown option.");
      const answers = command.optionId === QUESTION_SUBMIT_OPTION ? command.answers : undefined;
      if (answers !== undefined) {
        const problem = answersProblem(request.questions ?? [], answers);
        if (problem !== null) return reject(problem);
      }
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
          // 不挡回合的提问:回合没在等它(可能早就结束了)
          ...(request.background === true
            ? []
            : [runUpdated({ ...run, status: "running" }, ctx.now)]),
        ],
        effects: [
          {
            type: "runtime-request.respond",
            requestId: request.id,
            optionId: command.optionId,
            ...(answers === undefined ? {} : { answers }),
          },
        ],
      };
    }
  }
}
