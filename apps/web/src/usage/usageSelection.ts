/** 多选筛选的选中状态:`null` = 全选(默认),集合 = 只算这些。 */
export type Selection = ReadonlySet<string> | null;

export const isSelected = (selection: Selection, value: string): boolean =>
  selection === null || selection.has(value);

/** 点一项:切换它的选中状态;结果等于全选时回到 `null`,不会留下"选了全部"的集合。 */
export function toggleSelection(
  selection: Selection,
  all: ReadonlyArray<string>,
  value: string,
): Selection {
  const next = new Set(selection ?? all);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return all.every((item) => next.has(item)) ? null : next;
}

/** 只看这一项(排行里点一行)。 */
export const only = (all: ReadonlyArray<string>, value: string): Selection =>
  all.length === 1 && all[0] === value ? null : new Set([value]);

/** 请求参数:全选不传;集合可能含已经不存在的值,留着不碍事。 */
export const selectionParam = (selection: Selection): ReadonlyArray<string> | undefined =>
  selection === null ? undefined : [...selection].sort();
