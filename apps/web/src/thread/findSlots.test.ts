import { describe, expect, it } from "vite-plus/test";
import type { FindRange } from "./findRanges.ts";
import { findSlots } from "./findSlots.ts";

const range = (itemId: string, occurrence: number): FindRange => ({
  itemId,
  occurrence,
  range: { itemId, occurrence } as unknown as Range,
});
const ordinals: Record<string, number> = { m1: 10, m2: 20, live: 30 };
const shape = (slots: ReturnType<typeof findSlots>) =>
  slots.map((slot) => `${slot.itemId}#${slot.occurrence}${slot.range === null ? "?" : ""}`);

describe("findSlots", () => {
  it("没挂上的按服务端计数占位,挂着的以 DOM 为准,按时间线顺序排在一起", () => {
    const slots = findSlots({
      dom: [range("m1", 0), range("live", 0), range("live", 1)],
      hits: [
        { itemId: "old", runId: "r1", ordinal: 2, count: 2 },
        // 挂着的条目:服务端数了 3 个,渲染出来只有 1 个
        { itemId: "m1", runId: "r5", ordinal: 10, count: 3 },
        // 挂着但渲染结果里没有(比如命中在链接地址里):不算
        { itemId: "m2", runId: "r6", ordinal: 20, count: 1 },
        { itemId: "late", runId: "r9", ordinal: 40, count: 1 },
      ],
      ordinalOf: (itemId) => ordinals[itemId],
      mounted: (itemId) => itemId in ordinals,
      max: 100,
    });
    expect(shape(slots)).toEqual(["old#0?", "old#1?", "m1#0", "live#0", "live#1", "late#0?"]);
    expect(slots[0]).toMatchObject({ runId: "r1", range: null });
  });

  it("服务端结果还没回来:只有 DOM 的;总数到上限为止", () => {
    const dom = [range("m1", 0), range("m1", 1), range("m2", 0)];
    const base = { ordinalOf: (itemId: string) => ordinals[itemId], mounted: () => true };
    expect(shape(findSlots({ ...base, dom, hits: null, max: 100 }))).toEqual([
      "m1#0",
      "m1#1",
      "m2#0",
    ]);
    expect(shape(findSlots({ ...base, dom, hits: null, max: 2 }))).toEqual(["m1#0", "m1#1"]);
  });
});
