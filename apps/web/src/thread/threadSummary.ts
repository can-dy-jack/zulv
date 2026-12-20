import { isCompactRun, type PlanEntry, type Run, type TurnItem } from "@zulv/contracts";

import type { DetailsLayout } from "./threadViewPrefs.ts";

/** 对话详情卡片(`ThreadDetails.tsx`)的纯逻辑:当前待办、子 agent 列表、胶囊上的摘要。 */

export interface CurrentPlan {
  readonly runId: string;
  readonly entries: ReadonlyArray<PlanEntry>;
  readonly done: number;
}

/** 最近一个不算压缩、没被取消的回合。 */
function latestRun(runs: ReadonlyArray<Run>): Run | undefined {
  let latest: Run | undefined;
  for (const run of runs)
    if (
      !isCompactRun(run) &&
      run.status !== "cancelled" &&
      (latest === undefined || run.ordinal > latest.ordinal)
    )
      latest = run;
  return latest;
}

/** 线程里最后一份待办;空的不算,全部完成了又不是最近一轮的也不显示(那是做完的旧任务)。 */
export function currentPlan(
  items: ReadonlyArray<TurnItem>,
  runs: ReadonlyArray<Run>,
): CurrentPlan | null {
  const item = items.findLast((candidate) => candidate.type === "plan");
  const entries = item?.plan?.entries ?? [];
  if (item === undefined || entries.length === 0) return null;
  const done = entries.filter((entry) => entry.status === "completed").length;
  if (done === entries.length && latestRun(runs)?.id !== item.runId) return null;
  return { runId: item.runId, entries, done };
}

export interface SubagentEntry {
  /** 派出它的工具调用条目的 id。 */
  readonly id: string;
  readonly runId: string;
  readonly title: string;
  readonly status: TurnItem["status"];
  /** 它自己做了几个工具调用。 */
  readonly actions: number;
  /** 它最近一个工具调用的标题。 */
  readonly current: string | null;
}

export const MAX_SUBAGENTS = 6;

/** 时间线里(已加载的部分)派出的子 agent:运行中的在前,其余最近的在前,最多 `MAX_SUBAGENTS` 个。 */
export function subagentsOf(items: ReadonlyArray<TurnItem>): SubagentEntry[] {
  // 工具调用的 id 只保证在一个回合里不重复
  const key = (runId: string, nativeId: string) => `${runId}\0${nativeId}`;
  const children = new Map<string, { count: number; last: string }>();
  for (const item of items) {
    const parent = item.tool?.parentId;
    if (parent === undefined) continue;
    const entry = children.get(key(item.runId, parent));
    children.set(key(item.runId, parent), { count: (entry?.count ?? 0) + 1, last: item.text });
  }
  const launches = items.filter((item) => item.tool?.subagent === true);
  return launches
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        Number(b.item.status === "running") - Number(a.item.status === "running") ||
        b.index - a.index,
    )
    .slice(0, MAX_SUBAGENTS)
    .map(({ item }) => {
      const child = children.get(key(item.runId, item.tool!.nativeId));
      return {
        id: item.id,
        runId: item.runId,
        title: item.text,
        status: item.status,
        actions: child?.count ?? 0,
        current: child?.last ?? null,
      };
    });
}

/** 卡片里各组有多少东西。 */
export interface DetailsCounts {
  /** 分支名;不是 Git 线程或还不知道是 null。 */
  readonly branch: string | null;
  readonly plan: { readonly done: number; readonly total: number } | null;
  readonly subagents: number;
  readonly subagentsRunning: number;
  /** 终端、浏览器标签页、检测到的服务、agent 启动的进程,加起来。 */
  readonly background: number;
  /** 有"上下文与用量"可看(线程里有过回合,或者有上下文用量)。 */
  readonly usage: boolean;
  /** 当前会话上下文已用的百分比;不知道是 null。 */
  readonly contextPercent: number | null;
}

export type SummarySegment =
  | { readonly kind: "usage"; readonly percent: number | null }
  | { readonly kind: "branch"; readonly branch: string }
  | { readonly kind: "plan"; readonly done: number; readonly total: number }
  | { readonly kind: "subagents"; readonly count: number }
  | { readonly kind: "background"; readonly count: number };

/** 胶囊上的几段:上下文占比、分支、待办 3/7、运行中的子 agent、后台任务数;没有的段不出。 */
export function summarySegments(counts: DetailsCounts): SummarySegment[] {
  return [
    ...(counts.usage ? [{ kind: "usage" as const, percent: counts.contextPercent }] : []),
    ...(counts.branch === null ? [] : [{ kind: "branch" as const, branch: counts.branch }]),
    ...(counts.plan === null ? [] : [{ kind: "plan" as const, ...counts.plan }]),
    ...(counts.subagentsRunning > 0
      ? [{ kind: "subagents" as const, count: counts.subagentsRunning }]
      : []),
    ...(counts.background > 0 ? [{ kind: "background" as const, count: counts.background }] : []),
  ];
}

/** 各组都空:整张卡片不出。 */
export const hasDetails = (counts: DetailsCounts): boolean =>
  counts.usage ||
  counts.branch !== null ||
  counts.plan !== null ||
  counts.subagents > 0 ||
  counts.background > 0;

/** 进程已经跑了多久:`8s`、`3m`、`1h 05m`、`2d 3h`。 */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/**
 * 卡片能不能停在时间线右侧留白里:内容列 760px 居中,两边各要放下卡片(`DETAILS_CARD_WIDTH`)加间距
 * (`DETAILS_GUTTER`,左右各留一点、让开滚动条)。和 `ThreadDetails.module.css` 的 `.card` 宽度一致。
 */
export const TIMELINE_COLUMN_WIDTH = 760;
export const DETAILS_CARD_WIDTH = 264;
export const DETAILS_GUTTER = 28;
export const fitsBeside = (width: number): boolean =>
  width >= TIMELINE_COLUMN_WIDTH + 2 * (DETAILS_CARD_WIDTH + DETAILS_GUTTER);

/**
 * 挤占模式给卡片让出的宽度:卡片本身 + 它离右边的距离(`--space-3` 12px)+ 时间线 10px 的细滚动条。
 * 时间线的滚动容器和输入区在右边各加这么多内边距,滚动条仍留在窗口边缘,内容列和输入框在剩下的宽度里居中。
 */
export const DETAILS_INSET = DETAILS_CARD_WIDTH + 12 + 10;
export const fitsPushed = (width: number): boolean =>
  width >= TIMELINE_COLUMN_WIDTH + DETAILS_INSET + 10;

/**
 * 卡片这会儿怎么摆:`float` 停在留白里,`push` 占位让内容往左,`null` 放不下(收成胶囊)。
 * 偏好是 float 时宽度够就浮着、不够但还放得下就自动改成 push;偏好是 push 时放得下就一直 push。
 */
export function detailsPlacement(width: number, layout: DetailsLayout): "float" | "push" | null {
  if (layout === "float" && fitsBeside(width)) return "float";
  return fitsPushed(width) ? "push" : null;
}
