import { useTranslation } from "../i18n/index.ts";
import { useTheme } from "../theme/index.ts";

// 推理已包含在输出里；柱状图、环图和图例共用同一套分组和配色。
const parts = ["input", "cacheRead", "cacheWrite", "output"] as const;

export function useTokenParts() {
  const { t } = useTranslation();
  const { tokens } = useTheme().resolved;
  const colors = {
    input: tokens.link,
    cacheRead: tokens.success,
    cacheWrite: tokens.warning,
    output: tokens["syntax-keyword"],
  };
  return parts.map((key) => ({ key, color: colors[key], name: t(`tokensPage.parts.${key}`) }));
}
