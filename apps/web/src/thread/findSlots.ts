import type { ThreadSearchResult } from "@zulv/contracts";
import type { FindRange } from "./findRanges.ts";

/**
 * 对话内查找的一个命中位置。挂着的条目以渲染出来的文字为准(`range` 有值,和 DOM 一一对应);
 * 没挂上的条目(长对话只挂了一段)按服务端在原文里数的个数占位(`range` 为 null),选中时先把它挂上。
 */
export interface FindSlot {
  readonly itemId: string;
  readonly runId: string | null;
  /** 条目的 ordinal(时间线顺序)。 */
  readonly ordinal: number;
  /** 条目里的第几个命中:重新计数后据此认回"当前这一个"。 */
  readonly occurrence: number;
  readonly range: Range | null;
}

/**
 * 按时间线顺序合并两路命中:服务端的(覆盖全部条目)和 DOM 里的(挂着的条目,含流式新增的、只在渲染结果里
 * 出现的文字)。挂着的条目只认 DOM 的计数(服务端数到了、渲染出来却没有的,比如链接地址里的,不算);
 * 最多 `max` 个。`ordinalOf` 给挂着的条目排序(服务端的命中自带 ordinal),`mounted` 判断条目在不在 DOM 里。
 */
export function findSlots(input: {
  readonly dom: ReadonlyArray<FindRange>;
  readonly hits: ThreadSearchResult["hits"] | null;
  readonly ordinalOf: (itemId: string) => number | undefined;
  readonly mounted: (itemId: string) => boolean;
  readonly max: number;
}): FindSlot[] {
  const { dom, hits, ordinalOf, mounted, max } = input;
  const ranges = new Map<string, FindRange[]>();
  for (const match of dom) {
    const list = ranges.get(match.itemId);
    if (list === undefined) ranges.set(match.itemId, [match]);
    else list.push(match);
  }
  const entries: Array<{ itemId: string; runId: string | null; ordinal: number; count: number }> =
    [];
  const seen = new Set<string>();
  for (const hit of hits ?? []) {
    seen.add(hit.itemId);
    entries.push(hit);
  }
  for (const [itemId, list] of ranges)
    if (!seen.has(itemId))
      entries.push({
        itemId,
        runId: null,
        ordinal: ordinalOf(itemId) ?? Number.MAX_SAFE_INTEGER,
        count: list.length,
      });
  // 稳定排序:同一个 ordinal(理论上没有)保持原来的先后
  entries.sort((a, b) => a.ordinal - b.ordinal);
  const slots: FindSlot[] = [];
  for (const entry of entries) {
    const found = ranges.get(entry.itemId);
    if (found !== undefined)
      for (const match of found)
        slots.push({
          itemId: entry.itemId,
          runId: entry.runId,
          ordinal: entry.ordinal,
          occurrence: match.occurrence,
          range: match.range,
        });
    else if (!mounted(entry.itemId))
      for (let occurrence = 0; occurrence < entry.count; occurrence++)
        slots.push({
          itemId: entry.itemId,
          runId: entry.runId,
          ordinal: entry.ordinal,
          occurrence,
          range: null,
        });
    if (slots.length >= max) return slots.slice(0, max);
  }
  return slots;
}
