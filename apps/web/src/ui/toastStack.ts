/** 堆叠的几何:可见条数、展开时的间距、收起时每层露出的高度和缩小比例。 */
export const STACK = { visible: 3, gap: 8, peek: 10, shrink: 0.05 } as const;

export interface StackSlot {
  /** 离锚定边(顶部或底部)的距离,px,朝屏幕里为正。 */
  readonly offset: number;
  readonly scale: number;
  /** 收起时后面的卡片压成最前那张的高度;其余用自己的高度(`undefined` = 还没量到)。 */
  readonly height: number | undefined;
  /** 收起时后面的卡片只露出边,内容藏起来。 */
  readonly contentHidden: boolean;
  /** 超出可见条数:整张藏起,不能点也不能聚焦。 */
  readonly hidden: boolean;
  readonly zIndex: number;
}

/**
 * 每条提示摆在哪。`entries` 按出现顺序、最新的在最后,最新的排在最前面。
 * 正在退场的(`open: false`)不占位:它停在原处淡出,比它旧的立刻补上来。
 */
export function layoutStack(
  entries: ReadonlyArray<{ readonly id: string; readonly open: boolean }>,
  heights: Readonly<Record<string, number>>,
  expanded: boolean,
): ReadonlyMap<string, StackSlot> {
  const slots = new Map<string, StackSlot>();
  // 排在当前这条前面(比它新)、还开着的条数和总高度
  let ahead = 0;
  let aheadHeight = 0;
  let frontHeight: number | undefined;
  for (let index = entries.length - 1; index >= 0; index--) {
    const { id, open } = entries[index]!;
    const own = heights[id];
    const depth = Math.min(ahead, STACK.visible);
    const behind = !expanded && ahead > 0;
    slots.set(id, {
      offset: expanded ? aheadHeight + ahead * STACK.gap : depth * STACK.peek,
      scale: expanded ? 1 : 1 - depth * STACK.shrink,
      height: behind ? frontHeight : own,
      contentHidden: behind,
      hidden: ahead >= STACK.visible,
      zIndex: index + 1,
    });
    if (!open) continue;
    if (ahead === 0) frontHeight = own;
    ahead++;
    aheadHeight += own ?? 0;
  }
  return slots;
}
