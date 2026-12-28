import { useSyncExternalStore } from "react";
import { createStore, type Store } from "@zulv/client-runtime/store";
import { parseMascotSpot, type MascotSpot } from "../composer/mascot/pandaModel.ts";

export type OutlineSide = "left" | "right";
export const OUTLINE_SIDES: ReadonlyArray<OutlineSide> = ["left", "right"];

/** 对话详情卡片的摆法:float 浮在内容列右侧的留白里(放不下时自动改成 push),push 一直占位、内容整体往左让。 */
export type DetailsLayout = "float" | "push";
export const DETAILS_LAYOUTS: ReadonlyArray<DetailsLayout> = ["float", "push"];

/** 对话详情"上下文与用量"里可以收起的几块。 */
export type UsageBlock = "tokens" | "cost" | "activity";
export const USAGE_BLOCKS: ReadonlyArray<UsageBlock> = ["tokens", "cost", "activity"];

/** 对话界面上这几处浮层和入口的显示偏好,都存在本机(每台设备自己决定)。 */
export interface ThreadViewPreference {
  /** 时间线左侧的对话目录,默认开启。 */
  readonly outline: boolean;
  /** 对话目录靠哪一侧,默认左侧。 */
  readonly outlineSide: OutlineSide;
  /** 往上翻看历史时浮出的「回到底部」按钮,默认开启。 */
  readonly scrollToBottom: boolean;
  /** 右上角的用量入口(当前对话 agent 的用量),默认开启;关掉后也不会自动查用量。 */
  readonly usage: boolean;
  /** 时间线右上方的对话详情卡片(分支、待办、子 agent、后台任务),默认开启。 */
  readonly details: boolean;
  /** 宽度够时对话详情是展开的卡片(false 是收成小胶囊),默认展开。 */
  readonly detailsExpanded: boolean;
  /** 对话详情卡片的摆法,默认 float。 */
  readonly detailsLayout: DetailsLayout;
  /** "上下文与用量"里收起来的块,默认都展开。 */
  readonly usageCollapsed: ReadonlyArray<UsageBlock>;
  /** "待办"计划列表收起了,默认展开。 */
  readonly planCollapsed: boolean;
  /** 输入框右上角的可拖拽熊猫吉祥物,默认开启。 */
  readonly mascot: boolean;
  /** 熊猫被拖到哪儿待着了;藏起来时回默认位置。 */
  readonly mascotSpot: MascotSpot;
}

export const THREAD_VIEW_PREFERENCE_KEY = "zulv.thread-view";

export const DEFAULT_THREAD_VIEW_PREFERENCE: ThreadViewPreference = {
  outline: true,
  outlineSide: "left",
  scrollToBottom: true,
  usage: true,
  details: true,
  detailsExpanded: true,
  detailsLayout: "float",
  usageCollapsed: [],
  planCollapsed: false,
  mascot: true,
  mascotSpot: { kind: "composer", ratio: null },
};

const pick = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

/** 解析存过的偏好;坏数据、缺字段都回退默认(都默认开启)。 */
export function parseThreadViewPreference(value: unknown): ThreadViewPreference {
  if (typeof value !== "object" || value === null) return DEFAULT_THREAD_VIEW_PREFERENCE;
  const raw = value as {
    outline?: unknown;
    outlineSide?: unknown;
    scrollToBottom?: unknown;
    usage?: unknown;
    details?: unknown;
    detailsExpanded?: unknown;
    detailsLayout?: unknown;
    usageCollapsed?: unknown;
    planCollapsed?: unknown;
    mascot?: unknown;
    mascotSpot?: unknown;
  };
  return {
    outline: pick(raw.outline, DEFAULT_THREAD_VIEW_PREFERENCE.outline),
    outlineSide: raw.outlineSide === "right" ? "right" : "left",
    scrollToBottom: pick(raw.scrollToBottom, DEFAULT_THREAD_VIEW_PREFERENCE.scrollToBottom),
    usage: pick(raw.usage, DEFAULT_THREAD_VIEW_PREFERENCE.usage),
    details: pick(raw.details, DEFAULT_THREAD_VIEW_PREFERENCE.details),
    detailsExpanded: pick(raw.detailsExpanded, DEFAULT_THREAD_VIEW_PREFERENCE.detailsExpanded),
    detailsLayout: raw.detailsLayout === "push" ? "push" : "float",
    usageCollapsed: Array.isArray(raw.usageCollapsed)
      ? USAGE_BLOCKS.filter((block) => (raw.usageCollapsed as unknown[]).includes(block))
      : DEFAULT_THREAD_VIEW_PREFERENCE.usageCollapsed,
    planCollapsed: pick(raw.planCollapsed, DEFAULT_THREAD_VIEW_PREFERENCE.planCollapsed),
    mascot: pick(raw.mascot, DEFAULT_THREAD_VIEW_PREFERENCE.mascot),
    mascotSpot: parseMascotSpot(raw.mascotSpot),
  };
}

export interface ThreadViewPrefsController {
  readonly store: Store<ThreadViewPreference>;
  setOutline(value: boolean): void;
  setOutlineSide(value: OutlineSide): void;
  setScrollToBottom(value: boolean): void;
  setUsage(value: boolean): void;
  setDetails(value: boolean): void;
  setDetailsExpanded(value: boolean): void;
  setDetailsLayout(value: DetailsLayout): void;
  setUsageBlockOpen(block: UsageBlock, open: boolean): void;
  setPlanCollapsed(value: boolean): void;
  setMascot(value: boolean): void;
  setMascotSpot(value: MascotSpot): void;
}

export function createThreadViewPrefsController(env: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
}): ThreadViewPrefsController {
  let initial = DEFAULT_THREAD_VIEW_PREFERENCE;
  try {
    initial = parseThreadViewPreference(
      JSON.parse(env.storage.getItem(THREAD_VIEW_PREFERENCE_KEY) ?? "null"),
    );
  } catch {
    // 坏数据当作没设过
  }
  const store = createStore<ThreadViewPreference>(initial);
  const update = (patch: Partial<ThreadViewPreference>) => {
    const current = store.getState();
    const next: ThreadViewPreference = { ...current, ...patch };
    if (
      next.outline === current.outline &&
      next.outlineSide === current.outlineSide &&
      next.scrollToBottom === current.scrollToBottom &&
      next.usage === current.usage &&
      next.details === current.details &&
      next.detailsExpanded === current.detailsExpanded &&
      next.detailsLayout === current.detailsLayout &&
      next.usageCollapsed.join() === current.usageCollapsed.join() &&
      next.planCollapsed === current.planCollapsed &&
      next.mascot === current.mascot &&
      JSON.stringify(next.mascotSpot) === JSON.stringify(current.mascotSpot)
    )
      return;
    try {
      env.storage.setItem(THREAD_VIEW_PREFERENCE_KEY, JSON.stringify(next));
    } catch {
      // 存储不可用时只是不记住
    }
    store.setState(next);
  };
  return {
    store,
    setOutline: (value) => update({ outline: value }),
    setOutlineSide: (value) => update({ outlineSide: value }),
    setScrollToBottom: (value) => update({ scrollToBottom: value }),
    setUsage: (value) => update({ usage: value }),
    setDetails: (value) => update({ details: value }),
    setDetailsExpanded: (value) => update({ detailsExpanded: value }),
    setDetailsLayout: (value) => update({ detailsLayout: value }),
    setPlanCollapsed: (value) => update({ planCollapsed: value }),
    setMascot: (value) =>
      update(
        value
          ? { mascot: true }
          : { mascot: false, mascotSpot: DEFAULT_THREAD_VIEW_PREFERENCE.mascotSpot },
      ),
    setMascotSpot: (value) => update({ mascotSpot: value }),
    setUsageBlockOpen: (block, open) => {
      const collapsed = store.getState().usageCollapsed;
      update({
        usageCollapsed: USAGE_BLOCKS.filter((entry) =>
          entry === block ? !open : collapsed.includes(entry),
        ),
      });
    },
  };
}

// 没有 DOM 的环境(单元测试)里组件模块也会被 import:用内存存储,固定默认偏好。
const memoryStorage: Pick<Storage, "getItem" | "setItem"> = (() => {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
})();

export const threadViewPrefsController = createThreadViewPrefsController({
  storage: typeof window === "undefined" ? memoryStorage : localStorage,
});

const subscribe = (listener: () => void) => threadViewPrefsController.store.subscribe(listener);
const getSnapshot = () => threadViewPrefsController.store.getState();

export function useThreadViewPrefs(): ThreadViewPreference {
  // 第三个参数是服务端渲染(测试里的 renderToStaticMarkup)用的快照
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
