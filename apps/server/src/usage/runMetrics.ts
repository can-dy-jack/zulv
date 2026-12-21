import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import type { Db } from "../persistence/db.ts";
import { getRun } from "../orchestration/projection.ts";

type Interval = { start: number; end: number | null };

interface RunState {
  readonly threadId: string;
  readonly agentId: string;
  readonly startedAt: number;
  firstOutputAt: number | null;
  readonly tools: Map<string, Interval>;
  readonly waits: Interval[];
  /** 回合开始时会话的自报累计金额;不知道(接回的会话还没报过)是 null,这个回合就不算自报金额。 */
  readonly costBase: number | null;
}

interface SessionCost {
  /** 会话最近一次报的累计金额(美元);还没报过是 null(这样的 agent 一律不算自报金额)。 */
  last: number | null;
  /** 还没报过时的起点:新会话从 0 算起;接回的会话(累计里含着以前的花费)不知道,是 null。 */
  readonly origin: number | null;
  /** 刚结束的回合:回合结束后、下一个回合开始前到的金额更新补给它。 */
  finished: { runId: string; base: number | null } | null;
}

/** 区间并集的总长;没结束的区间按 `now` 结束。 */
export function unionLength(intervals: ReadonlyArray<Interval>, now: number): number {
  const sorted = intervals
    .map((interval) => [interval.start, interval.end ?? now] as const)
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let cursor = -Infinity;
  for (const [start, end] of sorted) {
    if (end <= cursor) continue;
    total += end - Math.max(start, cursor);
    cursor = end;
  }
  return total;
}

/** 累计金额的增量:变小了(agent 重启后从 0 算起)就把当前值当作增量。 */
const increment = (current: number, base: number): number =>
  current >= base ? current - base : current;

/**
 * 回合用时和自报金额。会话层把 agent 的事件旁路转过来(`event`),编排层在发出回合前调 `begin`、
 * 回答审批后调 `answered`;回合结束(`turn.terminal`)时写一行 `run_metrics`。
 * - 首个输出:第一个文本、工具调用或待办;
 * - 工具时间:工具调用从第一次出现到结束的区间并集(并行、子 agent 嵌套不重复算),减去其中等审批的部分;
 * - 模型时间 = 总时长 − (工具 ∪ 等审批)。
 * 统计是旁路:失败只警告,不影响回合。
 */
export function createRunMetrics(db: Db, now: () => number = Date.now) {
  const runs = new Map<string, RunState>();
  const costs = new Map<string, SessionCost>();

  const costOf = (threadId: string): SessionCost => {
    let entry = costs.get(threadId);
    if (entry === undefined) {
      entry = { last: null, origin: null, finished: null };
      costs.set(threadId, entry);
    }
    return entry;
  };

  function write(runId: string, state: RunState, status: string): void {
    const end = now();
    const duration = Math.max(0, end - state.startedAt);
    const waits = unionLength(state.waits, end);
    const busy = unionLength([...state.tools.values(), ...state.waits], end);
    const cost = costOf(state.threadId);
    const reported =
      state.costBase === null || cost.last === null ? null : increment(cost.last, state.costBase);
    const run = getRun(db, runId);
    db.prepare(
      `INSERT OR REPLACE INTO run_metrics
        (run_id, thread_id, agent_id, run_kind, origin, status, started_at, first_output_ms, duration_ms,
         model_ms, tool_ms, wait_ms, tool_calls, reported_cost_usd, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      runId,
      state.threadId,
      run?.agentId ?? state.agentId,
      run?.kind === "compact" ? "compact" : "message",
      run?.origin ?? null,
      status,
      state.startedAt,
      state.firstOutputAt === null ? null : state.firstOutputAt - state.startedAt,
      duration,
      Math.max(0, duration - busy),
      Math.max(0, busy - waits),
      waits,
      state.tools.size,
      reported,
      end,
    );
    cost.finished = { runId, base: state.costBase };
  }

  /** 回合结束后才到的金额更新:把新的增量记到刚结束的那个回合上。 */
  function lateCost(threadId: string, previous: number | null, current: number): void {
    const finished = costOf(threadId).finished;
    if (finished === null || finished.base === null) return;
    const total = increment(current, finished.base);
    if (previous !== null && previous === current) return;
    db.prepare("UPDATE run_metrics SET reported_cost_usd = ? WHERE run_id = ?").run(
      total,
      finished.runId,
    );
  }

  const guard = (label: string, action: () => void): void => {
    try {
      action();
    } catch (error) {
      console.warn(
        `run metrics: failed to ${label}`,
        error instanceof Error ? error.message : error,
      );
    }
  };

  return {
    /**
     * 线程开了一个新会话:之前的累计金额不再作数。新会话从 0 算起;接回的会话(累计里含着以前的花费)
     * 要等它报过一次才有基线。
     */
    sessionOpened(threadId: string, resumed: boolean): void {
      costs.set(threadId, { last: null, origin: resumed ? null : 0, finished: null });
    },

    /** 回合发出之前(`startTurn` / `compact`),或 agent 自己开始了一个回合。 */
    begin(threadId: string, runId: string, agentId: string): void {
      // 同一个线程里没等到结束的旧回合(发出时就失败了)不要了
      for (const [id, state] of runs) if (state.threadId === threadId) runs.delete(id);
      const cost = costOf(threadId);
      cost.finished = null;
      runs.set(runId, {
        threadId,
        agentId,
        startedAt: now(),
        firstOutputAt: null,
        tools: new Map(),
        waits: [],
        costBase: cost.last ?? cost.origin,
      });
    },

    /** 用户回答了这个回合的审批 / 提问。 */
    answered(runId: string): void {
      const open = runs.get(runId)?.waits.find((wait) => wait.end === null);
      if (open !== undefined) open.end = now();
    },

    event(threadId: string, event: AdapterEvent): void {
      if (event.type === "context.updated") {
        if (event.cost === undefined || event.cost.currency.toUpperCase() !== "USD") return;
        const cost = costOf(threadId);
        const previous = cost.last;
        cost.last = event.cost.amount;
        const active = [...runs.values()].some((state) => state.threadId === threadId);
        if (!active) guard("record a late cost", () => lateCost(threadId, previous, cost.last!));
        return;
      }
      if (!("runId" in event)) return;
      const state = runs.get(event.runId);
      if (state === undefined || state.threadId !== threadId) return;
      const at = now();
      switch (event.type) {
        case "item.delta":
        case "item.image":
        case "plan.updated":
          state.firstOutputAt ??= at;
          return;
        case "item.updated": {
          state.firstOutputAt ??= at;
          if (event.item.type !== "tool_call") return;
          const interval = state.tools.get(event.nativeKey);
          // agent 量过执行时间:就用它(卡片在生成参数时就出来了,出现时刻不是开始执行的时刻)
          const ran = event.item.durationMs;
          if (event.item.status !== "running" && ran !== undefined && ran >= 0)
            state.tools.set(event.nativeKey, { start: at - ran, end: at });
          else if (interval === undefined)
            state.tools.set(event.nativeKey, {
              start: at,
              end: event.item.status === "running" ? null : at,
            });
          else if (event.item.status !== "running" && interval.end === null) interval.end = at;
          return;
        }
        case "request.opened":
          // 不挡回合的提问:agent 没在等,不算等待时间
          if (event.background === true) return;
          state.waits.push({ start: at, end: null });
          return;
        case "request.closed": {
          if (event.background === true) return;
          const open = state.waits.find((wait) => wait.end === null);
          if (open !== undefined) open.end = at;
          return;
        }
        case "turn.terminal":
          runs.delete(event.runId);
          guard("record a turn", () => write(event.runId, state, event.status));
          return;
      }
    },
  };
}

export type RunMetrics = ReturnType<typeof createRunMetrics>;
