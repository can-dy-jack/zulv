/** 容器宽度(px)到列数:很宽 4 列,一般 3 列,窄 2 列,再窄 1 列;每列至少约 370px。按弹窗里列表自己的宽度算,不看窗口。 */
export const COLUMN_BREAKPOINTS: ReadonlyArray<{
  readonly minWidth: number;
  readonly columns: number;
}> = [
  { minWidth: 1500, columns: 4 },
  { minWidth: 1100, columns: 3 },
  { minWidth: 740, columns: 2 },
];

export function columnsFor(width: number): number {
  return COLUMN_BREAKPOINTS.find((item) => width >= item.minWidth)?.columns ?? 1;
}
