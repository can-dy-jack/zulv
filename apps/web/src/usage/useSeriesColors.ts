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
