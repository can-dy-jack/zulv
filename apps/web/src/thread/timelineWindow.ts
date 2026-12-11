import { isCompactRun, type Run, type RunDigest, type TurnItem } from "@zulv/contracts";

/**
 * 时间线只挂载一段连续的 run(长对话):`lo` 是最早挂着的 run,`hi` 是最晚的,`null` = 贴着末尾
 * (新来的 run 自动进窗口)。记 run id 而不是下标:末尾新增 run、回退删掉 run 之后窗口照样成立。
 * 往上翻到窗口顶、往下翻到窗口底(跳转后脱离了末尾)时按批扩展;跳到很远的地方时整段换成目标附近。
 */
export interface RunWindow {
  readonly lo: string;
  readonly hi: string | null;
}

export interface WindowRun {
  readonly id: string;
  /** 挂上它大概要渲染多少字(还没加载的按 `UNLOADED_RUN_SIZE` 估)。 */
  readonly size: number;
  readonly loaded: boolean;
  /** 由用户消息开启(不是压缩 run):窗口的顶边尽量停在这样的 run 上,轮次边界才完整。 */
  readonly startsTurn: boolean;
}

/** 一批(初次挂载、每次扩展)大约挂这么多字,最多这么多个 run;初次至少两个 run(看得到上一轮)。 */
export const WINDOW_BATCH_CHARS = 40_000;
export const WINDOW_BATCH_RUNS = 10;
const INITIAL_MIN_RUNS = 2;
/** 每个条目除正文外的开销(行、图标、按钮),按字数折算。 */
const ITEM_OVERHEAD = 200;
const UNLOADED_RUN_SIZE = 4_000;
/** 跳转时目标前后各挂几个 run。 */
const AROUND_BEFORE = 2;
const AROUND_AFTER = 3;

/** 所有有条目的 run(已加载的和 `olderRuns`),按时间顺序。 */
export function windowRuns(
  runs: ReadonlyArray<Run>,
  items: ReadonlyArray<TurnItem>,
  olderRuns: ReadonlyArray<RunDigest>,
): WindowRun[] {
  const sizes = new Map<string, number>();
  for (const item of items)
    sizes.set(item.runId, (sizes.get(item.runId) ?? 0) + item.text.length + ITEM_OVERHEAD);
  const older = new Set(olderRuns.map((digest) => digest.runId));
  const list: WindowRun[] = [];
  for (const run of runs) {
    const size = sizes.get(run.id);
    if (size === undefined && !older.has(run.id)) continue;
    list.push({
      id: run.id,
      size: size ?? UNLOADED_RUN_SIZE,
      loaded: size !== undefined,
      startsTurn: !isCompactRun(run),
    });
  }
  return list;
}

/** 从 `end`(不含)往上挂一批:累计到预算或个数为止,再往上补到一个开启轮次的 run。返回新的起点下标。 */
function batchUp(list: ReadonlyArray<WindowRun>, end: number, minRuns = 1): number {
  let start = end;
  let total = 0;
  while (
    start > 0 &&
    (end - start < minRuns || (total < WINDOW_BATCH_CHARS && end - start < WINDOW_BATCH_RUNS))
  ) {
    start -= 1;
    total += list[start]!.size;
  }
  while (start > 0 && !list[start]!.startsTurn) start -= 1;
  return start;
}

/** 从 `start`(不含)往下挂一批,返回新的终点下标(含)。 */
function batchDown(list: ReadonlyArray<WindowRun>, start: number): number {
  let end = start;
  let total = 0;
  while (end < list.length - 1 && total < WINDOW_BATCH_CHARS && end - start < WINDOW_BATCH_RUNS) {
    end += 1;
    total += list[end]!.size;
  }
  return end;
}

const at = (list: ReadonlyArray<WindowRun>, start: number, end: number): RunWindow => ({
  lo: list[start]!.id,
  hi: end >= list.length - 1 ? null : list[end]!.id,
});

/** 打开线程时:贴着末尾,挂最后一批。没有 run 时为 null。 */
export function initialWindow(list: ReadonlyArray<WindowRun>): RunWindow | null {
  if (list.length === 0) return null;
  return { lo: list[batchUp(list, list.length, INITIAL_MIN_RUNS)]!.id, hi: null };
}

/**
 * 窗口落在列表里的下标(含两端)。`lo` 没了(回退删掉的只会是末尾一段,说明窗口里的全没了)就退回
 * 初始窗口;`hi` 没了就当作贴着末尾。
 */
export function resolveWindow(
  window: RunWindow | null,
  list: ReadonlyArray<WindowRun>,
): { readonly start: number; readonly end: number; readonly window: RunWindow } | null {
  const lo = window === null ? -1 : list.findIndex((run) => run.id === window.lo);
  const effective = lo === -1 ? initialWindow(list) : window;
  if (effective === null) return null;
  const start = list.findIndex((run) => run.id === effective.lo);
  const hi = effective.hi === null ? -1 : list.findIndex((run) => run.id === effective.hi);
  const end = hi === -1 || hi < start ? list.length - 1 : hi;
  return { start, end, window: at(list, start, end) };
}

/** 往上多挂一批;已经到顶就原样返回。 */
export function extendUp(window: RunWindow, list: ReadonlyArray<WindowRun>): RunWindow {
  const resolved = resolveWindow(window, list);
  if (resolved === null || resolved.start === 0) return window;
  return at(list, batchUp(list, resolved.start), resolved.end);
}

/** 往下多挂一批(脱离末尾时);挂到最后一个 run 就恢复贴着末尾。 */
export function extendDown(window: RunWindow, list: ReadonlyArray<WindowRun>): RunWindow {
  const resolved = resolveWindow(window, list);
  if (resolved === null || window.hi === null) return window;
  return at(list, resolved.start, batchDown(list, resolved.end));
}

/** 跳到某个 run:离窗口顶不远(一批以内)就往上扩到它,否则换成它前后几个 run。 */
export function windowFor(
  window: RunWindow | null,
  list: ReadonlyArray<WindowRun>,
  runId: string,
): RunWindow | null {
  const target = list.findIndex((run) => run.id === runId);
  if (target === -1) return window;
  const resolved = resolveWindow(window, list);
  if (resolved !== null && target >= resolved.start && target <= resolved.end)
    return resolved.window;
  if (resolved !== null && target < resolved.start && batchUp(list, resolved.start) <= target)
    return at(list, batchUp(list, resolved.start), resolved.end);
  let start = Math.max(0, target - AROUND_BEFORE);
  while (start > 0 && !list[start]!.startsTurn) start -= 1;
  return at(list, start, Math.min(list.length - 1, target + AROUND_AFTER));
}

/** 窗口里的 run id,以及其中还没加载的。 */
export function windowContents(
  window: RunWindow | null,
  list: ReadonlyArray<WindowRun>,
): { readonly runIds: ReadonlySet<string>; readonly missing: ReadonlyArray<string> } {
  const resolved = resolveWindow(window, list);
  if (resolved === null) return { runIds: new Set(), missing: [] };
  const slice = list.slice(resolved.start, resolved.end + 1);
  return {
    runIds: new Set(slice.map((run) => run.id)),
    missing: slice.filter((run) => !run.loaded).map((run) => run.id),
  };
}
