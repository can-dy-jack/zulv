/** `ids` 里的排在前面(按 ids 的顺序),没提到的保持原顺序跟在后面。 */
export function sortByIds<T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  ids: ReadonlyArray<string>,
): T[] {
  const listed = ids.flatMap((id) => items.filter((item) => item.id === id));
  return [...listed, ...items.filter((item) => !ids.includes(item.id))];
}
