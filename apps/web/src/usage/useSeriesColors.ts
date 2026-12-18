import { useTheme } from "../theme/index.ts";

/** 分类色板:主题里的一组分得开的系列色,按固定顺序取用;系列比色多时轮流使用(相邻的系列仍然不同)。 */
const PALETTE = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
  "chart-7",
  "chart-8",
  "chart-9",
  "chart-10",
] as const;

export function useSeriesColors(): ReadonlyArray<string> {
  const { tokens } = useTheme().resolved;
  return PALETTE.map((name) => tokens[name]);
}

/** 图表和表格按总 Token 固定配色,不随当前口径、排序和搜索变化。 */
export function seriesColorIndex(
  groups: ReadonlyArray<{ key: string | null; totalTokens: number }>,
) {
  return new Map(
    [...groups]
      .sort((a, b) => b.totalTokens - a.totalTokens || (a.key ?? "").localeCompare(b.key ?? ""))
      .map((item, index) => [item.key ?? "", index] as const),
  );
}
