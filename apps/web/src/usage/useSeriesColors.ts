import { useTheme } from "../theme/index.ts";

/** 分类色板:按主题里的语义色取,系列比色多时轮流使用(堆叠图里相邻的系列仍然不同)。 */
const PALETTE = [
  "link",
  "success",
  "warning",
  "syntax-keyword",
  "syntax-string",
  "syntax-function",
  "syntax-number",
  "syntax-type",
  "syntax-variable",
  "syntax-attr",
  "danger",
] as const;

export function useSeriesColors(): ReadonlyArray<string> {
  const { tokens } = useTheme().resolved;
  return PALETTE.map((name) => tokens[name]);
}
