import { randomUUID } from "node:crypto";
import {
  isActiveRunStatus,
  isCompactRun,
  MAX_PLAN_ENTRIES,
  MAX_PLAN_ENTRY_CHARS,
  MAX_PROPOSED_PLAN_CHARS,
  type ContextUsage,
  type DomainEvent,
  type MessageRef,
  type ResponseStreaming,
  type Run,
  type Thread,
  type ToolDetail,
  type TurnItem,
} from "@zulv/contracts";
import type { AttachmentStore } from "../threads/attachments.ts";
import { nowIso, type Db } from "../persistence/db.ts";
import { messageText, ref } from "../messages.ts";
import { isProvisionalTitle, sanitizeTitle } from "../threads/threadTitle.ts";
import {
  autoCompactionAfter,
  goalNotice,
  promoteNextQueued,
  startContinuation,
  refineTitleAfterFirstRun,
  startCompaction,
} from "../orchestration/decide.ts";
import {
  getRun,
  getThread,
  getTurnItem,
  listRunItems,
  listThreadItems,
  listRunRequests,
  loadProjection,
  maxTurnItemOrdinal,
  putToolDetail,
} from "../orchestration/projection.ts";
import { getProject } from "../workspace/projects.ts";
import type { Sink } from "../orchestration/sink.ts";
import type {
  AdapterEvent,
  CompactionSupport,
  SessionModelState,
} from "@zulv/provider-core/server/adapter";
import { splitBufferedText } from "./paragraphs.ts";
import { normalizeToolDetail, toolDetailSummary } from "./toolDetail.ts";

export interface IngestorOptions {
  readonly db: Db;
  readonly sink: Sink;
  /** agent 回传的图片存在这里;不传就丢掉图片块。 */
  readonly attachments?: AttachmentStore;
  /** 文本增量合并后写库的间隔。 */
  readonly flushMs?: number;
  /** 回复文本的推送方式,每次要推文本时读一次(设置里随时可改);不传就是 realtime。 */
  readonly streaming?: () => ResponseStreaming;
  /** paragraph 模式:两次推送文本的最小间隔、没有新文本多久后放出全部、被压住时重试的间隔。 */
  readonly paragraphMs?: number;
  readonly idleFlushMs?: number;
  readonly retryMs?: number;
  /** 兜底自动压缩的阈值(百分比,0 = 关),每次回合结束时读一次;不传就是关。 */
  readonly autoCompactPercent?: () => number;
  /** 第一个回合结束后按需补起标题(要配了标题生成器才开);不传就是关。 */
  readonly refineTitle?: boolean;
  /** agent 没报上下文窗口时,按模型能力补一个(估算用量时也用它);不知道是 null。 */
  readonly contextWindowOf?: (agentId: string, modelId: string | null) => number | null;
  /** 上下文用量两次写库的最小间隔。 */
  readonly contextMs?: number;
  /** agent 自己发起的回合没有 `provider-turn.start`,它的基线检查点由这里补(失败只记日志)。 */
  readonly captureBaseline?: (input: {
    threadId: string;
    runOrdinal: number;
    cwd: string;
  }) => Promise<void>;
  /**
   * 回合正常结束后先跑插件的 Stop hook(design.md §2.1):返回 null 表示这个 run 不用等(没有处理器、
   * 不是用户或续轮的回合);否则 run 保持运行中,等它给出结果再收尾,要续轮就在同一个事务里开下一个 run。
   */
  readonly afterTurn?: (
    threadId: string,
    run: Run,
    agentId: string | undefined,
  ) => Promise<AfterTurn> | null;
}

/** Stop hook 的结果:续轮(`prompt` 发给 agent,`message` 写成新 run 开头的说明),或不续。 */
export type AfterTurn =
  | {
      readonly kind: "continue";
      readonly prompt: string;
      readonly message: MessageRef;
      readonly depth: number;
    }
  | { readonly kind: "none" };

/** 连续续轮的上限(design.md §2.1)。 */
const MAX_HOOK_CONTINUATIONS = 3;

/** 回合开始时,会话的情况。 */
export interface RunSession {
  readonly agentId: string;
  readonly support: CompactionSupport;
  /** 会话支持回合中途插话。 */
  readonly steerable?: boolean;
}

/** 估算用量:每个 token 大约几个字符(偏保守,看不到的系统提示、工具输出会让真实值更大)。 */
const CHARS_PER_TOKEN = 4;

type TerminalStatus = "completed" | "interrupted" | "failed";

interface RunState {
  readonly threadId: string;
  readonly runId: string;
  nextOrdinal: number;
  readonly items: Map<string, TurnItem>;
  readonly dirty: Set<string>;
  /** 每个条目最近一次推给客户端的文本和时间(paragraph 模式据此决定要不要再推)。 */
  readonly delivered: Map<string, { readonly text: string; readonly at: number }>;
  /** 最近一次收到文本的时间。 */
  lastTextAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  session: RunSession | null;
  /** 压缩 run:它自己的 compaction 条目在 items 里的键是 `COMPACT_KEY`。 */
  compact: { readonly mode: "native" | "fallback" } | null;
  /** 还没写进库的工具调用详情(按条目 id),和条目事件在同一个事务里落库。 */
  readonly details: Map<string, ToolDetail>;
}

const COMPACT_KEY = "compact";
/** agent 自发回合开头那条 notice 的键(`${runId}:agent` 同时是这个 run 的 `userItemId`)。 */
const AGENT_NOTICE_KEY = "agent";

interface ContextState {
  pending: ContextUsage | null;
  lastWrittenAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** 这个 agent 在这个线程里报过用量(不用估算)。 */
  reportedBy: string | null;
}

const sameUsage = (a: ContextUsage | undefined, b: ContextUsage): boolean =>
  a !== undefined &&
  a.used === b.used &&
  a.size === b.size &&
  a.cost?.amount === b.cost?.amount &&
  a.cost?.currency === b.cost?.currency &&
  a.cache?.input === b.cache?.input &&
  a.cache?.read === b.cache?.read &&
  a.cache?.write === b.cache?.write &&
  a.estimated === b.estimated &&
  a.agentId === b.agentId &&
  a.nativeCompaction === b.nativeCompaction &&
  a.autoCompacts === b.autoCompacts;

const withContext = (thread: Thread, context: ContextUsage | null): Thread => {
  const { context: _previous, ...rest } = thread;
  return context === null ? rest : { ...rest, context };
};

/** 估算用的文字:最近一次压缩(含它的摘要)之后的对话。 */
function estimateTokens(items: ReadonlyArray<TurnItem>): number {
  let start = 0;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.type === "compaction" && item.status === "completed") {
      start = index;
      break;
    }
  }
  let chars = 0;
  for (const item of items.slice(start)) if (item.type !== "notice") chars += item.text.length;
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

const isText = (item: TurnItem) => item.type === "assistant_message" || item.type === "reasoning";

const clipPlan = (text: string): string =>
  text.length > MAX_PROPOSED_PLAN_CHARS ? `${text.slice(0, MAX_PROPOSED_PLAN_CHARS)}\n\n…` : text;

const MAX_RETRY_ERROR_CHARS = 200;
/** agent 发来的提示(扩展通知等)最多这么长。 */
const MAX_NOTICE_CHARS = 2000;
/** 重试提示里的错误:只取第一行,太长截断(provider 的错误可能是整段 JSON)。 */
const clipRetryError = (error: string): string => {
  const line = error.trim().split("\n")[0]!.trim();
  return line.length > MAX_RETRY_ERROR_CHARS ? `${line.slice(0, MAX_RETRY_ERROR_CHARS)}…` : line;
};

type ModeChanged = Extract<AdapterEvent, { type: "mode.changed" }>;
type ModelChanged = Extract<AdapterEvent, { type: "model.changed" }>;
/** 和 `decide` 校验线程设置的上限一致。 */
const MAX_MODEL_ID_LENGTH = 512;
const MAX_THINKING_LEVEL_LENGTH = 64;

/**
 * AdapterEvent → 领域事件。provider 的 id 只是引用,应用自己的 id 是主键:
 * turnItemId = runId + ":" + nativeKey,requestId 同理。
 */
export function createIngestor({
  db,
  sink,
  attachments,
  flushMs = 50,
  streaming = () => "realtime",
  paragraphMs = 400,
  idleFlushMs = 800,
  retryMs = 100,
  autoCompactPercent = () => 0,
  refineTitle = false,
  contextWindowOf = () => null,
  contextMs = 3000,
  captureBaseline,
  afterTurn,
}: IngestorOptions) {
  const runs = new Map<string, RunState>();
  const contexts = new Map<string, ContextState>();

  function ensureState(threadId: string, runId: string): RunState {
    let state = runs.get(runId);
    if (state === undefined) {
      state = {
        threadId,
        runId,
        nextOrdinal: maxTurnItemOrdinal(db, threadId) + 1,
        items: new Map(),
        dirty: new Set(),
        delivered: new Map(),
        lastTextAt: 0,
        timer: null,
        session: null,
        compact: null,
        details: new Map(),
      };
      runs.set(runId, state);
    }
    return state;
  }

  function drop(state: RunState): void {
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    runs.delete(state.runId);
  }

  const itemEvent = (item: TurnItem, at: string): DomainEvent => ({
    type: "turn-item.updated",
    threadId: item.threadId,
    occurredAt: at,
    payload: item,
  });

  function touch(state: RunState, key: string, item: TurnItem): void {
    state.items.set(key, { ...item, updatedAt: nowIso() });
    state.dirty.add(key);
  }

  function upsert(
    state: RunState,
    key: string,
    fields: Pick<TurnItem, "type" | "status" | "text" | "tool"> & {
      message?: MessageRef;
      attachments?: NonNullable<TurnItem["attachments"]>;
      compaction?: NonNullable<TurnItem["compaction"]>;
      plan?: NonNullable<TurnItem["plan"]>;
      proposedPlan?: string;
    },
  ): void {
    const existing = state.items.get(key);
    touch(
      state,
      key,
      existing === undefined
        ? {
            id: `${state.runId}:${key}`,
            threadId: state.threadId,
            runId: state.runId,
            ordinal: state.nextOrdinal++,
            updatedAt: "",
            ...fields,
          }
        : { ...existing, ...fields },
    );
  }

  /** 新的一段开始时,上一段文本就结束了。 */
  function settleText(state: RunState, exceptKey: string): void {
    for (const [key, item] of state.items) {
      if (key !== exceptKey && isText(item) && item.status === "running")
        touch(state, key, { ...item, status: "completed" });
    }
  }

  /**
   * 取出要推给客户端的条目事件。`mayHold` 时,paragraph 模式下还在写的文本只推到最后一个
   * 写完的 Markdown 块,并且两次推送至少隔 `paragraphMs`;被压住的条目留在 dirty 里等下一轮。
   */
  function takeDirtyEvents(state: RunState, mayHold = false): DomainEvent[] {
    const at = nowIso();
    const now = Date.now();
    let paragraph: boolean | undefined;
    const events: DomainEvent[] = [];
    for (const key of [...state.dirty]) {
      const item = state.items.get(key);
      if (item === undefined) {
        state.dirty.delete(key);
        continue;
      }
      let shown = item;
      if (mayHold && isText(item) && item.status === "running") {
        paragraph ??= streaming() === "paragraph";
        if (paragraph) {
          const previous = state.delivered.get(key);
          const ready = splitBufferedText(item.text).ready;
          if (
            (previous !== undefined && now - previous.at < paragraphMs) ||
            ready.length <= (previous?.text.length ?? 0)
          )
            continue;
          shown = { ...item, text: ready };
        }
      }
      state.delivered.set(key, { text: shown.text, at: now });
      // 只推了一部分的留在 dirty 里:之后写完新块,或者停顿超过 idleFlushMs,再补上
      if (shown === item) state.dirty.delete(key);
      events.push(itemEvent(shown, at));
    }
    return events;
  }

  function writeDetails(state: RunState): void {
    for (const [itemId, detail] of state.details)
      putToolDetail(db, { itemId, threadId: state.threadId, detail });
    state.details.clear();
  }

  /** `force`:不压文本,全部推出去(要弹出审批卡片之类,前面的文字必须先到)。 */
  function flush(state: RunState, force = false): void {
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    if (state.dirty.size === 0) return;
    const idle = Date.now() - state.lastTextAt >= idleFlushMs;
    const events = takeDirtyEvents(state, !force && !idle);
    if (
      events.length > 0 &&
      !sink.writeIfRunActive(state.threadId, state.runId, () => {
        writeDetails(state);
        return { events };
      })
    ) {
      drop(state);
      return;
    }
    if (state.dirty.size > 0) scheduleFlush(state, retryMs);
  }

  function scheduleFlush(state: RunState, ms = flushMs): void {
    if (state.timer !== null) return;
    state.timer = setTimeout(() => flush(state), ms);
  }

  /** 回合因为输出长度或请求次数的上限停下:写一条说明。 */
  function addLimitNotice(state: RunState, limit: "output" | "requests"): void {
    settleText(state, "");
    const message = ref(limit === "output" ? "run.outputLimit" : "run.requestLimit");
    upsert(state, `limit:${state.nextOrdinal}`, {
      type: "notice",
      status: "completed",
      text: messageText(message),
      message,
      tool: null,
    });
  }

  /**
   * "开始目标" / "继续目标"的提示。上一个记过目标的回合是同一个目标、停在半路,就是继续。
   * `announced` 为空串(codex 的 `/goal resume`)时用发消息时记下的原文。
   */
  function addGoalStarted(
    state: RunState,
    threadId: string,
    runId: string,
    announced: string,
  ): void {
    const runs = loadProjection(db, threadId)?.runs ?? [];
    const run = runs.find((entry) => entry.id === runId);
    if (run === undefined || run.goal?.dropped === true) return;
    const objective = announced || (run.goal?.objective ?? "");
    if (objective === "") return;
    const before = runs.findLast(
      (entry) =>
        entry.ordinal < run.ordinal && entry.status !== "cancelled" && entry.goal !== undefined,
    );
    // 比发消息时记下的原文:适配器拿到的可能还接着附件说明
    const resumed =
      before?.goal?.dropped !== true &&
      before !== undefined &&
      before.status !== "completed" &&
      before.goal?.objective === (run.goal?.objective ?? objective);
    const message = goalNotice(resumed ? "resumed" : "started", run.goal?.objective || objective);
    upsert(state, `goal-start:${state.nextOrdinal}`, {
      type: "notice",
      status: "completed",
      text: messageText(message),
      message,
      tool: null,
    });
    flush(state, true);
  }

  /** 改回合上的目标(见 `Run.goal`);用户取消过的不再动。 */
  function updateRunGoal(
    threadId: string,
    runId: string,
    change: (goal: Run["goal"]) => Run["goal"],
  ): void {
    sink.writeIfRunActive(threadId, runId, (run) => {
      if (run.goal?.dropped === true) return null;
      const goal = change(run.goal);
      if (goal === undefined || JSON.stringify(goal) === JSON.stringify(run.goal)) return null;
      const at = nowIso();
      return {
        events: [{ type: "run.updated", threadId, occurredAt: at, payload: { ...run, goal } }],
      };
    });
  }

  function finish(
    threadId: string,
    runId: string,
    status: TerminalStatus,
    options: {
      error: string | null;
      errorItemText?: string;
      errorItemMessage?: MessageRef;
      after?: AfterTurn;
    },
  ): void {
    const state = ensureState(threadId, runId);
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    // Stop hook 要续轮:用户点了停止就不续;有排队的消息(更新的用户指令)或连续续轮到了上限也不续,写一条说明
    let continuation = options.after?.kind === "continue" ? options.after : undefined;
    if (continuation !== undefined) {
      const current = loadProjection(db, threadId);
      const run = current?.runs.find((item) => item.id === runId);
      const skip =
        run === undefined || run.stopRequested
          ? null
          : current!.runs.some((item) => item.status === "queued")
            ? ref("plugin.stopQueued")
            : continuation.depth > MAX_HOOK_CONTINUATIONS
              ? ref("plugin.stopLimit", { limit: String(MAX_HOOK_CONTINUATIONS) })
              : undefined;
      if (skip !== undefined) {
        continuation = undefined;
        if (skip !== null)
          upsert(state, `hook-stop:${state.nextOrdinal}`, {
            type: "notice",
            status: "completed",
            text: messageText(skip),
            message: skip,
            tool: null,
          });
      }
    }
    // 用量先落库:自动压缩要看最新的
    flushContext(threadId);
    sink.writeIfRunActive(threadId, runId, (run) => {
      writeDetails(state);
      const at = nowIso();
      const compacting = isCompactRun(run);
      // 压缩 run 重启后内存里没有它的状态:从库里把它的条目补回来
      if (compacting && !state.items.has(COMPACT_KEY)) {
        const own = getTurnItem(db, run.userItemId);
        if (own !== null) state.items.set(COMPACT_KEY, own);
      }
      // 服务端重启后内存里没有条目:把库里还在 running 的补进来一并收尾
      for (const item of listRunItems(db, runId)) {
        if (item.status === "running" && ![...state.items.values()].some((i) => i.id === item.id))
          touch(state, item.id, item);
      }
      // 兜底压缩:成功的标准是 agent 写出了摘要
      const own = state.items.get(COMPACT_KEY);
      const fallbackDone =
        compacting &&
        state.compact?.mode === "fallback" &&
        status === "completed" &&
        own !== undefined &&
        own.text.trim() !== "";
      for (const [key, item] of state.items) {
        if (item.status !== "running") continue;
        const settled =
          key === COMPACT_KEY
            ? status === "completed" && (state.compact?.mode !== "fallback" || fallbackDone)
              ? "completed"
              : "failed"
            : isText(item) || status === "completed"
              ? "completed"
              : ("failed" as const);
        touch(state, key, { ...item, status: settled });
      }
      if (options.errorItemText !== undefined)
        upsert(state, `error:${state.nextOrdinal}`, {
          type: "error",
          status: "failed",
          text: options.errorItemText,
          ...(options.errorItemMessage === undefined ? {} : { message: options.errorItemMessage }),
          tool: null,
        });
      const events: DomainEvent[] = takeDirtyEvents(state);
      for (const request of listRunRequests(db, runId)) {
        // 不挡回合的提问回合结束后还能回答
        if (request.status === "pending" && request.background !== true)
          events.push({
            type: "runtime-request.updated",
            threadId,
            occurredAt: at,
            payload: { ...request, status: "cancelled" },
          });
      }
      let projection = loadProjection(db, threadId);
      const thread = projection?.thread ?? getThread(db, threadId);
      // 用量:兜底压缩完会话要重开(清掉);没报过用量的 agent 按对话文字估一个
      let context: ContextUsage | null | undefined;
      if (fallbackDone) context = null;
      else if (thread !== null && !compacting && status === "completed")
        context = estimate(thread, state, [...state.items.values()]);
      if (thread !== null && context !== undefined) {
        const next = withContext(thread, context);
        events.push({ type: "thread.contextChanged", threadId, occurredAt: at, payload: next });
        if (projection !== null) projection = { ...projection, thread: next };
      }
      // 续轮的 run 先以 queued 建出来(排在这个 run 结束之前),通知就不为这个 run 弹"完成"
      const continued =
        continuation === undefined || projection === null || status !== "completed"
          ? null
          : startContinuation(projection, {
              runId: randomUUID(),
              prompt: continuation.prompt,
              depth: continuation.depth,
              message: continuation.message,
              text: messageText(continuation.message),
              now: at,
              ordinalFloor: state.nextOrdinal,
            });
      if (continued !== null) events.push(continued.created);
      events.push({
        type: "run.updated",
        threadId,
        occurredAt: at,
        payload: { ...run, status, completedAt: at, error: options.error },
      });
      // 达到阈值:先自动压缩(排队的消息等它结束);否则队列里的下一条在同一个事务里接着开始。
      // 续轮优先(队列这时是空的),压缩等续轮结束后再判断
      const auto =
        continued === null &&
        projection !== null &&
        autoCompactionAfter(projection, run, status, autoCompactPercent());
      const next =
        continued !== null
          ? { events: continued.events, effects: continued.effects }
          : projection === null
            ? null
            : auto
              ? startCompaction(projection, {
                  runId: randomUUID(),
                  itemId: randomUUID(),
                  trigger: "auto",
                  now: at,
                  ordinalFloor: state.nextOrdinal,
                })
              : promoteNextQueued(projection, runId, at, state.nextOrdinal);
      events.push(...(next?.events ?? []));
      // 第一个回合结束:第一条消息信息量太低或上次起标题失败的,用有了回复的对话补起一次标题
      const refine =
        refineTitle && projection !== null
          ? refineTitleAfterFirstRun(projection, run, status, at)
          : null;
      events.push(...(refine?.events ?? []));
      const project = thread === null ? null : getProject(db, thread.projectId);
      const agentId = state.session?.agentId;
      return {
        events,
        effects: [
          ...(refine?.effects ?? []),
          ...(project?.isGit === true ? [{ type: "checkpoint.capture" as const, runId }] : []),
          ...(fallbackDone && agentId !== undefined
            ? [{ type: "provider-session.reset" as const, agentId }]
            : []),
          ...(next?.effects ?? []),
        ],
      };
    });
    drop(state);
  }

  /**
   * 回合结束时的估算用量:只给这个线程里没报过用量的 agent(已有 agent 上报的数就不动)。
   * 数据库里的条目加上内存里还没写进去的。
   */
  function estimate(
    thread: Thread,
    state: RunState,
    pending: ReadonlyArray<TurnItem>,
  ): ContextUsage | undefined {
    const session = state.session;
    if (session === null) return undefined;
    if (contexts.get(thread.id)?.reportedBy === session.agentId) return undefined;
    if (thread.context !== undefined && thread.context.estimated !== true) return undefined;
    // 不知道窗口多大,估出来的数也没法用(既算不出百分比,也触发不了自动压缩)
    const size = thread.contextWindow ?? contextWindowOf(session.agentId, thread.modelId ?? null);
    if (size === null) return undefined;
    const pendingIds = new Set(pending.map((item) => item.id));
    const items = [
      ...listThreadItems(db, thread.id).filter((item) => !pendingIds.has(item.id)),
      ...pending,
    ].sort((a, b) => a.ordinal - b.ordinal);
    return {
      used: estimateTokens(items),
      size,
      estimated: true,
      agentId: session.agentId,
      nativeCompaction: session.support.native,
      autoCompacts: session.support.automatic,
      updatedAt: nowIso(),
    };
  }

  function contextState(threadId: string): ContextState {
    let entry = contexts.get(threadId);
    if (entry === undefined) {
      entry = { pending: null, lastWrittenAt: 0, timer: null, reportedBy: null };
      contexts.set(threadId, entry);
    }
    return entry;
  }

  /** 把还没写的用量写进去(线程换了 agent 之后,旧会话报的就不要了)。 */
  function flushContext(threadId: string): void {
    const entry = contexts.get(threadId);
    if (entry === undefined) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = null;
    const usage = entry.pending;
    entry.pending = null;
    if (usage === null) return;
    entry.lastWrittenAt = Date.now();
    sink.writeIfThread(threadId, (thread) =>
      (thread.agentId !== undefined && thread.agentId !== usage.agentId) ||
      sameUsage(thread.context, usage)
        ? null
        : {
            events: [
              {
                type: "thread.contextChanged",
                threadId,
                occurredAt: usage.updatedAt,
                payload: withContext(thread, usage),
              },
            ],
          },
    );
  }

  /** 不挡回合的提问回合结束后还开着,agent 撤回它时也要收掉(不动已结束的 run)。 */
  function closeBackgroundRequest(threadId: string, runId: string, requestId: string): void {
    sink.writeIfThread(threadId, () => {
      const request = listRunRequests(db, runId).find((r) => r.id === requestId);
      if (request?.status !== "pending" || request.background !== true) return null;
      return {
        events: [
          {
            type: "runtime-request.updated",
            threadId,
            occurredAt: nowIso(),
            payload: { ...request, status: "cancelled" },
          },
        ],
      };
    });
  }

  return {
    /**
     * 回合开始前登记,之后该 run 的 provider 事件才会被接收;过期事件一律丢弃。
     * `session` 是这个回合用的会话(压缩 run 据此决定原生还是兜底、估算用量)。
     */
    beginRun(threadId: string, runId: string, session?: RunSession): void {
      const state = ensureState(threadId, runId);
      if (session === undefined) return;
      state.session = session;
      const run = getRun(db, runId);
      if (run === null || !isCompactRun(run)) return;
      const mode = session.support.native ? "native" : "fallback";
      state.compact = { mode };
      const own = getTurnItem(db, run.userItemId);
      if (own === null) return;
      state.items.set(COMPACT_KEY, own);
      if (own.compaction?.mode !== mode)
        upsert(state, COMPACT_KEY, {
          type: "compaction",
          status: own.status,
          text: own.text,
          tool: null,
          compaction: { trigger: run.compactTrigger ?? "manual", ...own.compaction, mode },
        });
      flush(state);
    },

    /** 会话报来的上下文用量(不属于回合):至少隔 `contextMs` 写一次,回合结束前一定写。 */
    context(
      threadId: string,
      agentId: string,
      usage: {
        readonly used: number;
        readonly size: number | null;
        readonly cost?: ContextUsage["cost"];
        readonly cache?: ContextUsage["cache"];
      },
      support: CompactionSupport,
    ): void {
      const entry = contextState(threadId);
      entry.reportedBy = agentId;
      const thread = getThread(db, threadId);
      if (thread === null) return;
      entry.pending = {
        used: Math.round(usage.used),
        size:
          usage.size ?? thread.contextWindow ?? contextWindowOf(agentId, thread.modelId ?? null),
        ...(usage.cost === undefined ? {} : { cost: usage.cost }),
        ...(usage.cache === undefined ? {} : { cache: usage.cache }),
        agentId,
        nativeCompaction: support.native,
        autoCompacts: support.automatic,
        updatedAt: nowIso(),
      };
      const wait = entry.lastWrittenAt + contextMs - Date.now();
      if (wait <= 0) return flushContext(threadId);
      if (entry.timer === null) entry.timer = setTimeout(() => flushContext(threadId), wait);
    },

    /**
     * agent 自己进出了计划模式(不属于回合,由会话层转过来):线程的开关跟上;退出计划时 agent 落在的权限档
     * 能对应上就一并改线程的权限模式。线程已经换了 agent 时旧会话报的丢掉。正在跑的回合里留一条提示。
     */
    modeChanged(threadId: string, agentId: string, event: ModeChanged): void {
      let synced: string | undefined;
      const written = sink.writeIfThread(threadId, (thread) => {
        if (thread.agentId !== undefined && thread.agentId !== agentId) return null;
        if ((thread.planMode ?? false) === event.planMode) return null;
        // 旧线程没有权限模式:不替它定一个
        const runtimeMode =
          event.runtimeMode !== undefined && thread.runtimeMode !== undefined
            ? event.runtimeMode
            : thread.runtimeMode;
        if (runtimeMode !== thread.runtimeMode) synced = runtimeMode;
        return {
          events: [
            {
              type: "thread.planModeChanged",
              threadId,
              occurredAt: nowIso(),
              payload: {
                ...thread,
                planMode: event.planMode,
                ...(runtimeMode === undefined ? {} : { runtimeMode }),
              },
            },
          ],
        };
      });
      if (!written) return;
      const state = [...runs.values()].find((entry) => entry.threadId === threadId);
      if (state === undefined) return;
      const message = event.planMode
        ? ref("session.planEntered")
        : synced === undefined
          ? ref("session.planExited")
          : ref("session.planExitedMode", { mode: synced });
      upsert(state, `notice:${state.nextOrdinal}`, {
        type: "notice",
        status: "completed",
        text: messageText(message),
        message,
        tool: null,
      });
      flush(state);
    },

    /**
     * agent 自己换了模型或思考强度(不属于回合,由会话层转过来):线程明确选过的那项跟上,不然下一回合开始时
     * 又会被切回去(omp 进计划模式换成计划用的模型、在 agent 里打 `/switch`)。线程没选过的(用 agent 默认的)
     * 不替它定:会话报的当前模型照常记在 run 上。线程已经换了 agent 时旧会话报的丢掉。
     */
    modelChanged(threadId: string, agentId: string, event: ModelChanged): void {
      sink.writeIfThread(threadId, (thread) => {
        if (thread.agentId !== undefined && thread.agentId !== agentId) return null;
        const modelId = event.modelId?.trim();
        const level = event.thinkingLevel?.trim();
        const followModel =
          modelId !== undefined &&
          modelId !== "" &&
          modelId.length <= MAX_MODEL_ID_LENGTH &&
          thread.modelId !== undefined &&
          thread.modelId !== modelId;
        const followLevel =
          level !== undefined &&
          level !== "" &&
          level.length <= MAX_THINKING_LEVEL_LENGTH &&
          thread.thinkingLevel !== undefined &&
          thread.thinkingLevel !== level;
        if (!followModel && !followLevel) return null;
        const at = nowIso();
        const withModel = followModel ? { ...thread, modelId } : thread;
        return {
          events: [
            ...(followModel
              ? [
                  {
                    type: "thread.modelChanged" as const,
                    threadId,
                    occurredAt: at,
                    payload: withModel,
                  },
                ]
              : []),
            ...(followLevel
              ? [
                  {
                    type: "thread.thinkingLevelChanged" as const,
                    threadId,
                    occurredAt: at,
                    payload: { ...withModel, thinkingLevel: level },
                  },
                ]
              : []),
          ],
        };
      });
    },

    /**
     * agent 没等 `startTurn` 就自己开始了一个回合(Codex 的 goal 续轮等):建一个没有用户消息的 run 承接它的事件,
     * 开头放一条说明性的 notice(也是这个 run 的 `userItemId`,时间线靠它定位回复头)。线程里已有活跃或排队的 run
     * 时放弃(这个回合的事件之后都会被当成过期的丢掉);线程已经换了 agent 时旧会话报的也丢掉。
     */
    agentTurnStarted(
      threadId: string,
      runId: string,
      session: RunSession,
      model: SessionModelState,
    ): void {
      const created: { run?: Run; cwd?: string } = {};
      const written = sink.writeIfThread(threadId, (thread) => {
        if (thread.agentId !== undefined && thread.agentId !== session.agentId) return null;
        const projection = loadProjection(db, threadId);
        if (
          projection === null ||
          projection.runs.some((run) => isActiveRunStatus(run.status) || run.status === "queued")
        )
          return null;
        const at = nowIso();
        const thinking = model.thinking?.current;
        const run: Run = {
          id: runId,
          threadId,
          ordinal: projection.runs.length + 1,
          status: "running",
          userItemId: `${runId}:${AGENT_NOTICE_KEY}`,
          stopRequested: false,
          startedAt: at,
          completedAt: null,
          error: null,
          origin: "agent",
          agentId: session.agentId,
          ...(thread.modelId !== undefined
            ? { modelId: thread.modelId }
            : model.modelId === null || model.modelId === ""
              ? {}
              : { defaultModelId: model.modelId }),
          ...(thinking == null || thinking === "" ? {} : { thinkingLevel: thinking }),
          ...(session.steerable === true ? { steerable: true as const } : {}),
        };
        created.run = run;
        created.cwd = thread.cwd;
        return { events: [{ type: "run.created", threadId, occurredAt: at, payload: run }] };
      });
      const run = created.run;
      if (!written || run === undefined) return;
      const cwd = created.cwd;
      this.beginRun(threadId, runId, session);
      const state = ensureState(threadId, runId);
      const message = ref("run.agentInitiated");
      upsert(state, AGENT_NOTICE_KEY, {
        type: "notice",
        status: "completed",
        text: messageText(message),
        message,
        tool: null,
      });
      flush(state, true);
      if (cwd !== undefined)
        void captureBaseline?.({ threadId, runOrdinal: run.ordinal, cwd }).catch((error: unknown) =>
          console.warn("baseline checkpoint failed", error),
        );
    },

    /**
     * agent 自己起的标题:只在第一条消息触发的标题还没出来时采用(顶替我们自己的生成),用户改过名的不动。
     * 首条消息的截断或原样(先推占位、后推真标题的 agent 很多,Kimi、DeepSeek 只推这个)不算标题。
     */
    agentTitle(threadId: string, agentId: string, raw: string): void {
      const first = listThreadItems(db, threadId).find((item) => item.type === "user_message");
      if (isProvisionalTitle(raw, first?.text ?? "")) return;
      const title = sanitizeTitle(raw);
      if (title === "") return;
      sink.writeIfThread(threadId, (thread) => {
        if (thread.agentId !== undefined && thread.agentId !== agentId) return null;
        if (thread.titleRenamed === true || thread.titleRegeneration?.mode !== "initial")
          return null;
        const { titleRegeneration: _regeneration, titleError: _error, ...rest } = thread;
        return {
          events: [
            {
              type: "thread.titleChanged",
              threadId,
              occurredAt: nowIso(),
              payload: { ...rest, title },
            },
          ],
        };
      });
    },

    /** agent 预测的下一条消息(`null` = 撤回)。线程已经换了 agent 的话,旧会话报的不要。 */
    promptSuggestion(threadId: string, agentId: string, text: string | null): void {
      sink.writeIfThread(threadId, (thread) => {
        if (thread.agentId !== undefined && thread.agentId !== agentId) return null;
        if ((thread.promptSuggestion ?? null) === text) return null;
        const { promptSuggestion: _previous, ...rest } = thread;
        return {
          events: [
            {
              type: "thread.promptSuggestionChanged",
              threadId,
              occurredAt: nowIso(),
              payload: text === null ? rest : { ...rest, promptSuggestion: text },
            },
          ],
        };
      });
    },

    /** 只报百分比的 agent(Kiro):按窗口大小换算;窗口不知道就当没报。 */
    contextPercent(
      threadId: string,
      agentId: string,
      percent: number,
      support: CompactionSupport,
    ): void {
      const thread = getThread(db, threadId);
      if (thread === null) return;
      const size = thread.contextWindow ?? contextWindowOf(agentId, thread.modelId ?? null);
      if (size === null) return;
      this.context(threadId, agentId, { used: (percent / 100) * size, size }, support);
    },

    /** 会话重开了(兜底压缩、换了 agent):之前谁报过用量不再作数。 */
    forgetContext(threadId: string): void {
      const entry = contexts.get(threadId);
      if (entry?.timer != null) clearTimeout(entry.timer);
      contexts.delete(threadId);
    },

    handle(threadId: string, event: AdapterEvent): void {
      // 用量不属于回合,走 `context()`(由会话层转过来);命令列表由会话层自己记
      if (
        event.type === "context.updated" ||
        event.type === "context.percent" ||
        event.type === "commands.updated" ||
        event.type === "promptSuggestion.updated" ||
        event.type === "title.updated" ||
        event.type === "mode.changed" ||
        event.type === "model.changed" ||
        event.type === "turn.usage" ||
        event.type === "turn.credits" ||
        event.type === "turn.anchor" ||
        event.type === "turn.started"
      )
        return;
      const state = runs.get(event.runId);
      if (state === undefined || state.threadId !== threadId) {
        // 回合早已结束(run 不在了)时撤回的不挡回合的提问
        if (event.type === "request.closed" && event.background === true)
          closeBackgroundRequest(threadId, event.runId, `${event.runId}:${event.nativeKey}`);
        return;
      }
      switch (event.type) {
        case "item.delta": {
          // 兜底压缩:agent 写的就是摘要,放进压缩条目,不当作一条回复
          if (state.compact?.mode === "fallback" && event.itemType === "assistant_message") {
            const own = state.items.get(COMPACT_KEY);
            if (own !== undefined) {
              state.lastTextAt = Date.now();
              touch(state, COMPACT_KEY, { ...own, text: own.text + event.text });
              scheduleFlush(state);
              return;
            }
          }
          settleText(state, event.nativeKey);
          state.lastTextAt = Date.now();
          const existing = state.items.get(event.nativeKey);
          upsert(state, event.nativeKey, {
            type: event.itemType,
            status: "running",
            text: (existing?.text ?? "") + event.text,
            tool: null,
          });
          scheduleFlush(state);
          return;
        }
        case "item.image": {
          // agent 回传的图片:存成附件,在时间线里是一条没有文字、带图片的助手消息
          settleText(state, event.nativeKey);
          const saved = attachments?.saveGenerated(threadId, event.data) ?? null;
          if (saved === null) {
            console.warn(`dropped an image the agent returned (${event.mimeType})`);
            return;
          }
          state.lastTextAt = Date.now();
          upsert(state, event.nativeKey, {
            type: "assistant_message",
            status: "completed",
            text: "",
            attachments: [saved],
            tool: null,
          });
          flush(state);
          return;
        }
        case "item.updated": {
          settleText(state, event.nativeKey);
          const { detail: raw, proposedPlan, ...item } = event.item;
          if (item.type !== "tool_call") state.lastTextAt = Date.now();
          // 详情单独存,条目里只带"有详情"和 diff 行数;这次没给详情就沿用之前的
          const detail = item.tool === null ? null : normalizeToolDetail(raw);
          const summary =
            detail === null
              ? state.items.get(event.nativeKey)?.tool?.detail
              : toolDetailSummary(detail);
          upsert(state, event.nativeKey, {
            ...item,
            tool:
              item.tool === null || summary === undefined
                ? item.tool
                : { ...item.tool, detail: summary },
            ...(proposedPlan === undefined || proposedPlan.trim() === ""
              ? {}
              : { proposedPlan: clipPlan(proposedPlan) }),
          });
          if (detail !== null) state.details.set(state.items.get(event.nativeKey)!.id, detail);
          flush(state);
          return;
        }
        case "plan.updated": {
          settleText(state, event.nativeKey);
          const entries = event.entries.slice(0, MAX_PLAN_ENTRIES).map((entry) => ({
            content: entry.content.slice(0, MAX_PLAN_ENTRY_CHARS),
            priority: entry.priority,
            status: entry.status,
          }));
          upsert(state, event.nativeKey, {
            type: "plan",
            status: "completed",
            text: entries.map((entry) => entry.content).join("\n"),
            tool: null,
            plan: { entries },
          });
          flush(state);
          return;
        }
        case "compaction.updated": {
          settleText(state, event.nativeKey);
          // 压缩 run 里的压缩就是它自己那一条;普通回合里的是 agent 自己发起的
          const key = state.compact !== null ? COMPACT_KEY : event.nativeKey;
          const existing = state.items.get(key);
          upsert(state, key, {
            type: "compaction",
            status:
              event.status === "running"
                ? "running"
                : event.status === "completed"
                  ? "completed"
                  : "failed",
            text: event.summary ?? existing?.text ?? "",
            tool: null,
            compaction: {
              trigger: existing?.compaction?.trigger ?? event.trigger,
              mode: "native",
              ...(event.tokensBefore === undefined
                ? existing?.compaction?.tokensBefore === undefined
                  ? {}
                  : { tokensBefore: existing.compaction.tokensBefore }
                : { tokensBefore: event.tokensBefore }),
              ...(event.tokensAfter === undefined
                ? existing?.compaction?.tokensAfter === undefined
                  ? {}
                  : { tokensAfter: existing.compaction.tokensAfter }
                : { tokensAfter: event.tokensAfter }),
            },
          });
          flush(state);
          return;
        }
        case "request.opened":
          flush(state, true);
          sink.writeIfRunActive(threadId, event.runId, (run) => {
            const at = nowIso();
            return {
              events: [
                {
                  type: "runtime-request.updated",
                  threadId,
                  occurredAt: at,
                  payload: {
                    id: `${event.runId}:${event.nativeKey}`,
                    threadId,
                    runId: event.runId,
                    title: event.title,
                    options: event.options,
                    ...(event.questions === undefined ? {} : { questions: event.questions }),
                    ...(event.plan === undefined || event.plan.trim() === ""
                      ? {}
                      : { plan: clipPlan(event.plan) }),
                    ...(event.background === true ? { background: true as const } : {}),
                    ...(event.url === undefined ? {} : { url: event.url }),
                    status: "pending",
                    selectedOptionId: null,
                  },
                },
                // 不挡回合的提问:agent 接着干活,回合不进入等待
                ...(event.background === true
                  ? []
                  : [
                      {
                        type: "run.updated" as const,
                        threadId,
                        occurredAt: at,
                        payload: { ...run, status: "waiting" as const },
                      },
                    ]),
              ],
            };
          });
          return;
        case "request.closed": {
          const requestId = `${event.runId}:${event.nativeKey}`;
          const written = sink.writeIfRunActive(threadId, event.runId, (run) => {
            const requests = listRunRequests(db, event.runId);
            const request = requests.find((r) => r.id === requestId);
            if (request?.status !== "pending") return null;
            const at = nowIso();
            // 不挡回合的提问不让回合等待
            const stillWaiting = requests.some(
              (r) => r.id !== requestId && r.status === "pending" && r.background !== true,
            );
            return {
              events: [
                {
                  type: "runtime-request.updated",
                  threadId,
                  occurredAt: at,
                  payload: { ...request, status: "cancelled" },
                },
                ...(stillWaiting || run.status !== "waiting"
                  ? []
                  : [
                      {
                        type: "run.updated" as const,
                        threadId,
                        occurredAt: at,
                        payload: { ...run, status: "running" as const },
                      },
                    ]),
              ],
            };
          });
          if (!written && event.background === true)
            closeBackgroundRequest(threadId, event.runId, requestId);
          return;
        }
        case "turn.steered": {
          // 插话进了这个回合:之前的文字到此为止,插话的消息排在后面,之后的输出是在回应它
          settleText(state, "");
          flush(state, true);
          const steerId = event.steerId;
          sink.writeIfRunActive(threadId, event.runId, () => {
            const queued = getRun(db, steerId);
            if (queued === null || queued.status !== "queued" || queued.threadId !== threadId)
              return null;
            const at = nowIso();
            const { queuedText, queuedAttachments, steering: _steering, ...rest } = queued;
            const item: TurnItem = {
              id: queued.userItemId,
              threadId,
              runId: event.runId,
              ordinal: state.nextOrdinal++,
              type: "user_message",
              status: "completed",
              text: queuedText ?? "",
              ...(queuedAttachments === undefined ? {} : { attachments: queuedAttachments }),
              tool: null,
              updatedAt: at,
            };
            return {
              events: [
                itemEvent(item, at),
                {
                  type: "run.updated",
                  threadId,
                  occurredAt: at,
                  payload: {
                    ...rest,
                    status: "cancelled",
                    completedAt: at,
                    steeredInto: event.runId,
                  },
                },
              ],
            };
          });
          return;
        }
        case "goal.updated": {
          const { objective } = event;
          if (event.started === true && objective !== null)
            addGoalStarted(state, threadId, event.runId, objective);
          // 不追了也留着记录、标成取消:直接去掉的话,更早一个暂停的目标会重新冒出来
          updateRunGoal(threadId, event.runId, (goal) =>
            objective !== null
              ? // `/goal resume` 时适配器不知道原文,留着记过的
                { objective: objective || (goal?.objective ?? "") }
              : goal === undefined
                ? undefined
                : { ...goal, dropped: true },
          );
          return;
        }
        case "goal.stopped": {
          settleText(state, "");
          const goal = getRun(db, event.runId)?.goal;
          if (event.ok && event.action === "pause")
            updateRunGoal(
              threadId,
              event.runId,
              (goal) => goal && { ...goal, resume: "/goal resume" },
            );
          const message = !event.ok
            ? ref("run.goalStopFailed")
            : goalNotice(
                goal?.dropped === true ? "cancelled" : "paused",
                goal?.objective ?? event.objective,
              );
          upsert(state, `goal:${state.nextOrdinal}`, {
            type: "notice",
            status: "completed",
            text: messageText(message),
            message,
            tool: null,
          });
          flush(state, true);
          return;
        }
        case "notice.added": {
          settleText(state, "");
          const text = event.text.trim();
          if (text === "") return;
          // 原文;用 key 只是为了让界面把它留在回合里原位(不提到用户消息上面)
          const message = ref("run.agentNotice", {
            text: text.length > MAX_NOTICE_CHARS ? `${text.slice(0, MAX_NOTICE_CHARS)}…` : text,
          });
          upsert(state, `agent-notice:${state.nextOrdinal}`, {
            type: "notice",
            status: "completed",
            text: messageText(message),
            message,
            tool: null,
          });
          flush(state, true);
          return;
        }
        case "retry.updated": {
          settleText(state, "");
          const capped = event.maxAttempts !== undefined;
          const params = {
            error: clipRetryError(event.error),
            attempt: String(event.attempt),
            ...(capped ? { max: String(event.maxAttempts) } : {}),
          };
          // 没报等多久的(Codex 的重连)不写秒数;没报最多几次的(opencode)不写上限
          const message =
            event.status === "waiting"
              ? event.delayMs === undefined
                ? ref(capped ? "run.retryingNow" : "run.retryingUncappedNow", params)
                : ref(capped ? "run.retrying" : "run.retryingUncapped", {
                    ...params,
                    seconds: String(Math.max(1, Math.round(event.delayMs / 1000))),
                  })
              : ref(
                  event.status === "succeeded"
                    ? "run.retrySucceeded"
                    : event.status === "failed"
                      ? capped
                        ? "run.retryFailed"
                        : "run.retryFailedUncapped"
                      : "run.retryCancelled",
                  params,
                );
          upsert(state, `retry:${event.nativeKey}`, {
            type: "notice",
            status: event.status === "waiting" ? "running" : "completed",
            text: messageText(message),
            message,
            tool: null,
          });
          flush(state, true);
          return;
        }
        case "turn.terminal": {
          // 正常结束、有 Stop hook:等它跑完再收尾(这期间 run 还在运行中,用户点停止由 hook 那边接住)
          if (event.status === "completed" && afterTurn !== undefined) {
            const run = getRun(db, event.runId);
            const pending =
              run === null || !isActiveRunStatus(run.status)
                ? null
                : afterTurn(threadId, run, state.session?.agentId);
            if (pending !== null) {
              settleText(state, "");
              flush(state, true);
              const limit = event.limit;
              void pending
                .catch((error: unknown): AfterTurn => {
                  console.warn("Stop hooks failed", error);
                  return { kind: "none" };
                })
                .then((after) => {
                  if (limit !== undefined) addLimitNotice(state, limit);
                  finish(threadId, event.runId, "completed", { error: null, after });
                })
                // 关服务时库可能已经关了:run 留在运行中,重启对账会收尾
                .catch((error: unknown) =>
                  console.warn("could not finish the run after Stop hooks", error),
                );
              return;
            }
          }
          if (event.status === "completed" && event.limit !== undefined)
            addLimitNotice(state, event.limit);
          finish(threadId, event.runId, event.status, {
            error: event.error,
            ...(event.status === "failed" && event.error !== null
              ? { errorItemText: event.error }
              : {}),
          });
          return;
        }
      }
    },

    /** 回合之外的失败(spawn 失败、副作用永久失败、重启恢复):把 run 收尾并留下一条 error 条目。 */
    finishRun(
      threadId: string,
      runId: string,
      status: TerminalStatus,
      failure: string | MessageRef | null,
      options: { errorItem?: boolean } = {},
    ): void {
      const text = failure === null || typeof failure === "string" ? failure : messageText(failure);
      finish(threadId, runId, status, {
        error: text,
        ...(text !== null && options.errorItem !== false ? { errorItemText: text } : {}),
        ...(failure !== null && typeof failure !== "string" ? { errorItemMessage: failure } : {}),
      });
    },

    /** 往时间线里放一条说明性的 error 条目(如"会话上下文已重置")。 */
    notice(threadId: string, runId: string, message: MessageRef): void {
      const state = ensureState(threadId, runId);
      upsert(state, `notice:${state.nextOrdinal}`, {
        type: "notice",
        status: "completed",
        text: messageText(message),
        message,
        tool: null,
      });
      flush(state);
    },

    dispose(): void {
      for (const state of [...runs.values()]) drop(state);
      for (const entry of contexts.values()) if (entry.timer !== null) clearTimeout(entry.timer);
      contexts.clear();
    },
  };
}

export type Ingestor = ReturnType<typeof createIngestor>;
