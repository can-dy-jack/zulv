import {
  isActiveRunStatus,
  isCompactRun,
  type Checkpoint,
  type Run,
  type ThreadFork,
  type TurnItem,
} from "@zulv/contracts";
import { hasOccurrence } from "../ui/textFind.ts";

/**
 * 时间线的行:
 * - 回合进行中,用户消息下面是一行"已工作 12s"(working),中间过程按原样列出,
 *   末尾那组工作只显示一行"正在做的事"(live work),什么都没在动时末尾加"思考中"(thinking)。
 * - 回合正常结束后,中间过程(思考、工具调用、中间的回复)收进同一位置的一行"工作了 1m 03s"(fold),
 *   只留最后一条回复;点开再看。失败、被停止的回合不收起,方便看出了什么事。
 * - 连续的思考 / 工具调用合成一组;不在末尾的组只显示一句摘要("运行了 3 条命令、读取了 2 个文件")。
 */
export type TimelineRow =
  | {
      readonly kind: "user";
      readonly key: string;
      readonly item: TurnItem;
      /** 是这一轮的消息(不是压缩):可以编辑后从这里重新开始。 */
      readonly rewindable: boolean;
      /** 回合进行中插进来的消息(不是这一轮开头那条)。 */
      readonly steered: boolean;
      /** 这一轮开头那条消息,并且这一轮是在计划模式里跑的。 */
      readonly planMode: boolean;
    }
  | { readonly kind: "working"; readonly key: string; readonly startedAt: string | null }
  | {
      readonly kind: "fold";
      readonly key: string;
      readonly runId: string;
      readonly durationMs: number | null;
      readonly startedAt: string | null;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "assistant";
      readonly key: string;
      readonly item: TurnItem;
      /** 回合最后一条回复、回合已结束:下面带复制和时间。 */
      readonly meta: boolean;
      /** 带 meta 的回复所在的回合由用户消息开启:可以重新生成、从这里分支。 */
      readonly rewindable: boolean;
      /** 该回合的 git 改动统计;挂在回复文字和复制/时间工具行之间显示(工具行悬停才出现,
       *  统计放在它上面才能紧跟回复)。没有文字回复的回合仍以独立 checkpoint 行显示。 */
      readonly checkpoint?: Checkpoint | undefined;
    }
  | {
      readonly kind: "work";
      readonly key: string;
      readonly groupId: string;
      readonly entries: ReadonlyArray<TurnItem>;
      /** 进行中回合末尾的那组:只显示最新一项。 */
      readonly live: boolean;
      /** live 且确实在动(不在等审批、最新一项没失败):带扫光。 */
      readonly active: boolean;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "thinking";
      readonly key: string;
      /** run 还在 starting(建工作区、启动/接回 Provider 会话):写"正在启动 Provider"而不是"思考中"。 */
      readonly starting: boolean;
    }
  | { readonly kind: "item"; readonly key: string; readonly item: TurnItem }
  | {
      /** agent 的待办清单;`latest` 是整段时间线里最新的那份(默认展开)。 */
      readonly kind: "plan";
      readonly key: string;
      readonly item: TurnItem;
      readonly latest: boolean;
      /** 所在的回合还在进行:正在做的那项带扫光。 */
      readonly active: boolean;
    }
  | {
      /** agent 要退出计划模式时交上来的计划(带 `proposedPlan` 的工具调用):这一轮的交付物,不收起。 */
      readonly kind: "proposed-plan";
      readonly key: string;
      readonly item: TurnItem;
    }
  | {
      readonly kind: "handoff";
      readonly key: string;
      readonly item: TurnItem;
      readonly from: RunEndpoint;
      readonly to: RunEndpoint;
    }
  | {
      readonly kind: "model-switch";
      readonly key: string;
      readonly from: RunEndpoint;
      readonly to: RunEndpoint;
    }
  | {
      /** 回复顶部左侧的标识:这一轮由哪个 Provider、哪个模型、什么思考强度回答。 */
      readonly kind: "responder";
      readonly key: string;
      readonly responder: RunResponder;
    }
  | { readonly kind: "checkpoint"; readonly key: string; readonly checkpoint: Checkpoint }
  | {
      /** 被停止(带"已停止"提示)或失败的回合:由用户消息开启的可以重试。 */
      readonly kind: "run-note";
      readonly key: string;
      readonly runId: string;
      readonly status: "interrupted" | "failed";
      readonly rewindable: boolean;
    }
  | {
      /** 分支出来的线程:复制过来的历史到这里为止(没带历史时在最前面)。 */
      readonly kind: "fork-origin";
      readonly key: string;
      readonly fork: ThreadFork;
    };

/** 一个 run 用的 agent 和模型;`modelId` 为 null 是 agent 的默认模型。 */
export interface RunEndpoint {
  readonly agentId: string;
  readonly modelId: string | null;
}

/** 一轮回复实际用的 Provider、模型和思考强度(都是 run 开始时记下的)。 */
export interface RunResponder extends RunEndpoint {
  /** 用 agent 默认模型(`modelId` 为 null)时会话报告的实际模型;不知道是 null。 */
  readonly defaultModelId: string | null;
  /** 会话报告的当前思考强度;不知道是 null。 */
  readonly thinkingLevel: string | null;
}

export interface TimelineRowsInput {
  readonly items: ReadonlyArray<TurnItem>;
  readonly runs: ReadonlyArray<Run>;
  readonly checkpoints: ReadonlyArray<Checkpoint>;
  /** 展开了的已收起回合(run id)。 */
  readonly expandedRuns: ReadonlySet<string>;
  /** 展开了的工作组(组 id = 组里第一项的 id)。 */
  readonly expandedGroups: ReadonlySet<string>;
  /** 线程是从别的线程分支出来的。 */
  readonly forkedFrom?: ThreadFork | undefined;
  /**
   * `items` 是从对话开头算起的(长对话只挂了一段时,窗口顶在第一个 run 上才是);不是时最前面不放
   * "分支自…"那一行(没带历史的分支,它属于对话开头)。默认是。
   */
  readonly atHistoryStart?: boolean;
}

export interface TimelineTurn {
  readonly key: string;
  /** 这一段是否由用户消息开启(前置系统条目没有用户消息时为 false)。 */
  readonly startsWithUser: boolean;
  readonly rows: ReadonlyArray<TimelineRow>;
}

/**
 * 按用户消息把时间线切成一轮一轮:每条 `user` 行开启新的一轮,直到下一条 `user` 行之前。
 * 前面的轮次保持稳定的父节点 key 不重挂载,最后一轮可以单独设一整屏的最小高度把新提问锚定在顶部。
 */
export function partitionTimelineTurns(
  rows: ReadonlyArray<TimelineRow>,
): ReadonlyArray<TimelineTurn> {
  const turns: Array<{ key: string; startsWithUser: boolean; rows: TimelineRow[] }> = [];
  for (const row of rows) {
    if (row.kind === "user" || turns.length === 0)
      turns.push({
        key: row.kind === "user" ? `turn:${row.key}` : "turn:leading",
        startsWithUser: row.kind === "user",
        rows: [row],
      });
    else turns[turns.length - 1]!.rows.push(row);
  }
  return turns;
}

/** 行属于哪个 run(分支起点那一行不属于任何 run)。 */
export function rowRunId(row: TimelineRow): string | null {
  switch (row.kind) {
    case "user":
    case "assistant":
    case "item":
    case "plan":
    case "proposed-plan":
    case "handoff":
      return row.item.runId;
    case "work":
      return row.entries[0]!.runId;
    case "fold":
    case "run-note":
      return row.runId;
    case "checkpoint":
      return row.checkpoint.runId;
    case "working":
    case "responder":
    case "model-switch":
    case "thinking":
      return row.key.slice(row.key.indexOf(":") + 1);
    case "fork-origin":
      return null;
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

const shallowEqual = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
};

/**
 * 两行渲染出来是否一样:`buildTimelineRows` 每次都生成新的行对象,但没变的条目保持同一个引用(见
 * client-runtime 的 upsert)。字段按引用比较,`entries` 按元素比较,每次现算的小对象(responder、
 * from/to)按一层浅比较。据此让没变的回合跳过重渲染。
 */
export function sameRow(a: TimelineRow, b: TimelineRow): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => {
    const x = left[key];
    const y = right[key];
    if (Object.is(x, y)) return true;
    if (Array.isArray(x) && Array.isArray(y))
      return x.length === y.length && x.every((entry, index) => entry === y[index]);
    return isPlainObject(x) && isPlainObject(y) && shallowEqual(x, y);
  });
}

export const sameRows = (a: ReadonlyArray<TimelineRow>, b: ReadonlyArray<TimelineRow>): boolean =>
  a === b || (a.length === b.length && a.every((row, index) => sameRow(row, b[index]!)));

const isWork = (item: TurnItem) =>
  (item.type === "tool_call" && item.proposedPlan === undefined) || item.type === "reasoning";

const durationOf = (run: Run | undefined): number | null => {
  if (run?.startedAt == null || run.completedAt == null) return null;
  const ms = Date.parse(run.completedAt) - Date.parse(run.startedAt);
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
};

const endpointOf = (run: Run): RunEndpoint | null =>
  run.agentId === undefined ? null : { agentId: run.agentId, modelId: run.modelId ?? null };

export const responderOf = (run: Run): RunResponder | null =>
  run.agentId === undefined
    ? null
    : {
        agentId: run.agentId,
        modelId: run.modelId ?? null,
        defaultModelId: run.defaultModelId ?? null,
        thinkingLevel: run.thinkingLevel ?? null,
      };

/** 这个 run 之前最近一个已经开始、记过 agent 的 run 用的 agent 和模型。 */
const previousEndpoint = (runs: ReadonlyArray<Run>, run: Run): RunEndpoint | null => {
  let previous: Run | undefined;
  for (const candidate of runs)
    if (
      candidate.ordinal < run.ordinal &&
      candidate.startedAt !== null &&
      candidate.agentId !== undefined &&
      (previous === undefined || candidate.ordinal > previous.ordinal)
    )
      previous = candidate;
  return previous === undefined ? null : endpointOf(previous);
};

/** 带着此前对话换了 agent 的提示(新会话交接、接回原会话补发错过的回合)。 */
const isHandoffNotice = (item: TurnItem): boolean =>
  item.type === "notice" &&
  (item.message?.key === "session.handoff" || item.message?.key === "session.handoffDelta");

/** 发生在回合里的提示(进出计划模式、自动重试、被上限截住、agent 自己的通知):留在原位,不提到用户消息上面。 */
const IN_TURN_NOTICE_KEYS: ReadonlySet<string> = new Set([
  "session.planEntered",
  "session.planExited",
  "session.planExitedMode",
  "run.retrying",
  "run.retryingNow",
  "run.retrySucceeded",
  "run.retryFailed",
  "run.retryingUncapped",
  "run.retryingUncappedNow",
  "run.retryFailedUncapped",
  "run.retryCancelled",
  "run.outputLimit",
  "run.requestLimit",
  "run.agentNotice",
  "run.goalPaused",
  "run.goalCleared",
  "run.goalStopFailed",
  "run.goalStarted",
  "run.goalResumed",
  "run.goalPausedNamed",
  "run.goalClearedNamed",
]);
const isInTurnNotice = (item: TurnItem): boolean =>
  IN_TURN_NOTICE_KEYS.has(item.message?.key ?? "");

/** 回合里最后一条有内容的回复;收起时只留它。 */
function terminalReply(items: ReadonlyArray<TurnItem>): TurnItem | undefined {
  return items.findLast(
    (item) =>
      item.type === "assistant_message" &&
      (item.text.trim() !== "" || (item.attachments?.length ?? 0) > 0),
  );
}

/** 正常结束的回合里要收起的条目;不收起时返回 null。 */
function foldedItems(run: Run | undefined, items: ReadonlyArray<TurnItem>): Set<string> | null {
  if (run?.status !== "completed" || isCompactRun(run)) return null;
  if (items.some((item) => item.type === "error")) return null;
  const terminal = terminalReply(items);
  if (terminal === undefined) return null;
  const terminalIndex = items.indexOf(terminal);
  // 回合中途插的话:它前面最近的那条回复也留着,插话才有上文
  const kept = new Set<string>();
  items.forEach((item, index) => {
    if (item.type !== "user_message" || item.id === run.userItemId) return;
    const before = terminalReply(items.slice(0, index));
    if (before !== undefined) kept.add(before.id);
  });
  const hidden = new Set<string>();
  items.forEach((item, index) => {
    if (index < terminalIndex) {
      if (kept.has(item.id)) return;
      // 重试成功的提示是过程,和中间的工作一起收起
      if (
        isWork(item) ||
        item.type === "assistant_message" ||
        item.message?.key === "run.retrySucceeded"
      )
        hidden.add(item.id);
    } else if (index > terminalIndex && isWork(item) && item.status !== "failed") {
      // 回复之后收尾的工具调用也收起;失败的留着
      hidden.add(item.id);
    }
  });
  return hidden.size > 0 ? hidden : null;
}

/**
 * 对话内查找:收起的回合里有中间回复命中查找词的,要展开才看得见(返回这些 run id)。
 * 最后一条回复、用户消息本来就显示着,不算。
 */
export function runsRevealedByFind(input: {
  readonly items: ReadonlyArray<TurnItem>;
  readonly runs: ReadonlyArray<Run>;
  readonly query: string;
}): Set<string> {
  const { items, runs, query } = input;
  const revealed = new Set<string>();
  if (query === "") return revealed;
  const runById = new Map(runs.map((run) => [run.id, run]));
  const segments: Array<{ runId: string; items: TurnItem[] }> = [];
  for (const item of items) {
    const last = segments.at(-1);
    if (last?.runId === item.runId) last.items.push(item);
    else segments.push({ runId: item.runId, items: [item] });
  }
  for (const segment of segments) {
    const hidden = foldedItems(runById.get(segment.runId), segment.items);
    if (
      hidden !== null &&
      segment.items.some(
        (item) =>
          item.type === "assistant_message" &&
          hidden.has(item.id) &&
          hasOccurrence(item.text, query),
      )
    )
      revealed.add(segment.runId);
  }
  return revealed;
}

export function buildTimelineRows(input: TimelineRowsInput): TimelineRow[] {
  const {
    items,
    runs,
    checkpoints,
    expandedRuns,
    expandedGroups,
    forkedFrom,
    atHistoryStart = true,
  } = input;
  const runById = new Map(runs.map((run) => [run.id, run]));
  const rows: TimelineRow[] = [];
  const forkRow =
    forkedFrom === undefined
      ? null
      : ({ kind: "fork-origin", key: "fork-origin", fork: forkedFrom } as const);
  if (forkRow !== null && forkedFrom!.throughOrdinal === 0 && atHistoryStart) rows.push(forkRow);
  const latestPlanId = items.findLast((item) => item.type === "plan")?.id;

  // 按 run 切段(条目按 ordinal 排,同一个 run 的条目连续)
  const segments: Array<{ runId: string; items: TurnItem[] }> = [];
  for (const item of items) {
    const last = segments.at(-1);
    if (last?.runId === item.runId) last.items.push(item);
    else segments.push({ runId: item.runId, items: [item] });
  }

  for (const segment of segments) {
    const run = runById.get(segment.runId);
    const active = run !== undefined && isActiveRunStatus(run.status);
    const compact = run !== undefined && isCompactRun(run);
    const hidden = foldedItems(run, segment.items);
    const expanded = expandedRuns.has(segment.runId);
    const skip = (item: TurnItem) => hidden !== null && !expanded && hidden.has(item.id);
    const terminalId = active ? undefined : terminalReply(segment.items)?.id;
    const anchorIndex = segment.items.findIndex((item) => item.id === run?.userItemId);
    // 该回合的 git 改动统计:有文字回复时挂到最后一条回复上(显示在复制/时间工具行上方),
    // 没有文字回复时回退为独立行(见段末)。
    const segmentCheckpoint = checkpoints.find(
      (candidate) => candidate.runId === segment.runId && candidate.files.length > 0,
    );

    const header = (): TimelineRow | null => {
      if (compact || run === undefined) return null;
      const key = `header:${segment.runId}`;
      if (active) return { kind: "working", key, startedAt: run.startedAt };
      if (hidden === null) return null;
      return {
        kind: "fold",
        key,
        runId: segment.runId,
        durationMs: durationOf(run),
        startedAt: run.startedAt,
        expanded,
      };
    };

    const segmentRows: TimelineRow[] = [];

    // 回复的顶部:先是 Provider/模型/强度标识(run 开始后才知道),再是"已工作 / 工作了"标题行
    const pushHeader = () => {
      const responder = compact || run === undefined ? null : responderOf(run);
      if (responder !== null)
        segmentRows.push({ kind: "responder", key: `responder:${segment.runId}`, responder });
      const row = header();
      if (row !== null) segmentRows.push(row);
    };

    let group: TurnItem[] = [];
    const flushGroup = () => {
      if (group.length === 0) return;
      const groupId = group[0]!.id;
      segmentRows.push({
        kind: "work",
        key: `group:${groupId}`,
        groupId,
        entries: group,
        live: false,
        active: false,
        expanded: expandedGroups.has(groupId),
      });
      group = [];
    };

    const anchoredToUser = segment.items[anchorIndex]?.type === "user_message";

    // 换了 Provider 的交接提示:提到这个 run 的用户消息上面(用户消息不在这一段里就留在原处)
    const handoff = ((): Extract<TimelineRow, { kind: "handoff" }> | null => {
      if (!anchoredToUser) return null;
      const to = run === undefined ? null : endpointOf(run);
      const from = to === null ? null : previousEndpoint(runs, run!);
      const item = segment.items.find(isHandoffNotice);
      if (item === undefined || to === null || from === null || from.agentId === to.agentId)
        return null;
      return { kind: "handoff", key: item.id, item, from, to };
    })();

    // 回合开始前的系统提示(恢复会话、开启新会话、未换 Provider 时的交接、设置回退、worktree 脚本失败等):
    // 它们在用户消息入库后才写入,ordinal 排在用户消息之后;统一提到用户消息上面,不落在"已工作 xxx"下面
    const hoistedNotices = anchoredToUser
      ? segment.items.filter(
          (item) => item.type === "notice" && item.id !== handoff?.item.id && !isInTurnNotice(item),
        )
      : [];
    const hoistedNoticeIds = new Set(hoistedNotices.map((item) => item.id));

    if (anchorIndex === -1) pushHeader();
    segment.items.forEach((item, index) => {
      if (!skip(item)) {
        if (isWork(item)) group.push(item);
        else {
          flushGroup();
          switch (item.type) {
            case "user_message": {
              if (item.id === run?.userItemId) {
                // 换了 Provider:交接行当提示又当分隔线,放在这条用户消息上面
                if (handoff !== null) segmentRows.push(handoff);
                // 同一个 Provider 里换了模型:用户消息上面一条"旧模型 → 新模型"
                const to = run === undefined || compact ? null : endpointOf(run);
                const from = to === null ? null : previousEndpoint(runs, run!);
                if (
                  to !== null &&
                  from !== null &&
                  from.agentId === to.agentId &&
                  from.modelId !== to.modelId
                )
                  segmentRows.push({
                    kind: "model-switch",
                    key: `switch:${segment.runId}`,
                    from,
                    to,
                  });
                for (const notice of hoistedNotices)
                  segmentRows.push({ kind: "item", key: notice.id, item: notice });
              }
              segmentRows.push({
                kind: "user",
                key: item.id,
                item,
                rewindable: item.id === run?.userItemId && !compact,
                steered: run !== undefined && item.id !== run.userItemId && !compact,
                planMode: item.id === run?.userItemId && run.planMode === true,
              });
              break;
            }
            case "assistant_message":
              // 进行中、还没有内容的回复不占位:末尾的"思考中"代替它
              if (
                !(
                  item.status === "running" &&
                  item.text === "" &&
                  (item.attachments?.length ?? 0) === 0
                )
              ) {
                const isTerminal = item.id === terminalId;
                segmentRows.push({
                  kind: "assistant",
                  key: item.id,
                  item,
                  meta: isTerminal,
                  rewindable: isTerminal && anchoredToUser && !compact,
                  checkpoint: isTerminal ? segmentCheckpoint : undefined,
                });
              }
              break;
            case "plan":
              segmentRows.push({
                kind: "plan",
                key: item.id,
                item,
                latest: item.id === latestPlanId,
                active,
              });
              break;
            default:
              if (item.type === "tool_call")
                segmentRows.push({ kind: "proposed-plan", key: item.id, item });
              else if (item.id !== handoff?.item.id && !hoistedNoticeIds.has(item.id))
                segmentRows.push({ kind: "item", key: item.id, item });
          }
        }
      }
      if (index === anchorIndex) {
        flushGroup();
        pushHeader();
      }
    });
    flushGroup();

    if (active && !compact) {
      const waiting = run.status === "waiting";
      const last = segmentRows.at(-1);
      if (last?.kind === "work") {
        const latest = last.entries.at(-1)!;
        const live = {
          ...last,
          live: true,
          active: !waiting && latest.status !== "failed",
        };
        segmentRows[segmentRows.length - 1] = live;
      }
      const tail = segmentRows.at(-1);
      const streamingReply =
        tail?.kind === "assistant" && tail.item.status === "running" && tail.item.text !== "";
      const liveActivity = tail?.kind === "work" && tail.active;
      if (!waiting && !streamingReply && !liveActivity)
        segmentRows.push({
          kind: "thinking",
          key: `thinking:${segment.runId}`,
          starting: run.status === "starting",
        });
    }

    if (run?.status === "interrupted" || (run?.status === "failed" && anchoredToUser && !compact))
      segmentRows.push({
        kind: "run-note",
        key: `note:${segment.runId}`,
        runId: segment.runId,
        status: run.status,
        rewindable: anchoredToUser && !compact,
      });
    // 有文字回复时检查点已挂到最后一条回复上；没有文字回复(如只有工具调用)才回退为独立行。
    if (segmentCheckpoint !== undefined && terminalId === undefined)
      segmentRows.push({
        kind: "checkpoint",
        key: `checkpoint:${segment.runId}`,
        checkpoint: segmentCheckpoint,
      });

    rows.push(...segmentRows);
    if (forkRow !== null && run !== undefined && run.ordinal === forkedFrom!.throughOrdinal)
      rows.push(forkRow);
  }
  return rows;
}

export type ToolAction = "command" | "edit" | "read" | "search" | "fetch" | "other";

/** ACP 的 tool kind → 摘要里的动作。 */
export function toolAction(item: TurnItem): ToolAction {
  switch (item.tool?.kind) {
    case "execute":
      return "command";
    case "edit":
    case "delete":
    case "move":
      return "edit";
    case "read":
      return "read";
    case "search":
      return "search";
    case "fetch":
      return "fetch";
    default:
      return "other";
  }
}

const ACTION_PRIORITY: Record<ToolAction, number> = {
  command: 0,
  edit: 0,
  read: 1,
  search: 1,
  fetch: 1,
  other: 2,
};

export interface WorkSummary {
  /** 最多两类动作,按出现顺序;改文件按不同标题去重计数。 */
  readonly clauses: ReadonlyArray<{ readonly action: ToolAction; readonly count: number }>;
  /** 没写进 clauses 的其余工具调用数。 */
  readonly others: number;
  /** 整组只有思考时的思考段数(否则为 0)。 */
  readonly thoughts: number;
}

/** 工作组的摘要:写操作优先,最多列两类,其余合成"另外 N 个操作"。 */
export function summarizeWork(entries: ReadonlyArray<TurnItem>): WorkSummary {
  const tools = entries.filter((entry) => entry.type === "tool_call");
  if (tools.length === 0) return { clauses: [], others: 0, thoughts: entries.length };
  const groups = new Map<ToolAction, TurnItem[]>();
  for (const tool of tools) {
    const action = toolAction(tool);
    const list = groups.get(action);
    if (list === undefined) groups.set(action, [tool]);
    else list.push(tool);
  }
  const selected = [...groups]
    .map(([action, list], index) => ({ action, list, index }))
    .sort((a, b) => ACTION_PRIORITY[a.action] - ACTION_PRIORITY[b.action] || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const clauses = selected.map(({ action, list }) => ({
    action,
    count: action === "edit" ? new Set(list.map((tool) => tool.text)).size : list.length,
  }));
  const shown = selected.reduce((sum, { list }) => sum + list.length, 0);
  return { clauses, others: tools.length - shown, thoughts: 0 };
}

const THOUGHT_PREVIEW_MAX = 240;

/** 去掉行内 Markdown 标记(链接、图片、标题/列表符号、代码、强调),空白合并成一行。 */
export function stripMarkdown(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/`+|\*\*|~~/g, "")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?![\w*])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 思考内容的一行预览:有 `**小标题**` 行就取最后一个(Codex 的思考摘要
 * 一段一个小标题,最后一个才是"正在想的");否则取第一句。去掉 Markdown 标记。
 */
export function thoughtPreview(markdown: string): string {
  const headings = [...markdown.matchAll(/^\s*\*\*([^*\r\n]+)\*\*[ \t]*$/gm)];
  const heading = headings.at(-1)?.[1];
  const text = stripMarkdown(heading ?? markdown.slice(0, THOUGHT_PREVIEW_MAX * 4));
  if (heading !== undefined) return text.slice(0, THOUGHT_PREVIEW_MAX);
  // 中文句子以全角标点结尾,后面不跟空格
  const end = /[.?!]["'”’)]?(?=\s)|[。！？]["'”’）」』]?/.exec(text);
  return (end ? text.slice(0, end.index + end[0].length) : text).slice(0, THOUGHT_PREVIEW_MAX);
}

/** 时长:45s、3m 07s、1h 05m。 */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  if (minutes === 0) return `${total}s`;
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m ${String(total % 60).padStart(2, "0")}s`;
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
