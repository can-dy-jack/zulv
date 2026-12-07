import type { MermaidConfig } from "mermaid";
import type { ThemeDefinition } from "../../theme/tokens.ts";

/**
 * 把当前主题的语义 token 翻译成 mermaid 的配置。mermaid 要具体颜色(还要拿去算衍生色),
 * 读不了 CSS 变量,所以取主题解析后的值;只用不透明的表面色和文字色。
 * securityLevel 固定 strict:转义标签里的 HTML、禁用点击回调,输出的 SVG 再过 DOMPurify。
 */
export function mermaidConfig(theme: ThemeDefinition, fontFamily: string): MermaidConfig {
  const t = theme.tokens;
  return {
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    fontFamily,
    themeVariables: {
      darkMode: theme.colorScheme === "dark",
      fontFamily,
      background: t["bg-panel"],
      textColor: t["text-1"],
      titleColor: t["text-1"],
      lineColor: t["text-3"],
      primaryColor: t["bg-raised"],
      primaryTextColor: t["text-1"],
      primaryBorderColor: t["text-3"],
      secondaryColor: t["bg-overlay"],
      secondaryTextColor: t["text-1"],
      secondaryBorderColor: t["text-3"],
      tertiaryColor: t["bg-panel"],
      tertiaryTextColor: t["text-1"],
      tertiaryBorderColor: t["text-3"],
      mainBkg: t["bg-raised"],
      nodeBorder: t["text-3"],
      nodeTextColor: t["text-1"],
      clusterBkg: t["bg-panel"],
      clusterBorder: t["text-3"],
      edgeLabelBackground: t["bg-panel"],
      noteBkgColor: t["bg-overlay"],
      noteTextColor: t["text-1"],
      noteBorderColor: t["text-3"],
      actorBkg: t["bg-raised"],
      actorBorder: t["text-3"],
      actorTextColor: t["text-1"],
      actorLineColor: t["text-3"],
      signalColor: t["text-2"],
      signalTextColor: t["text-1"],
      labelBoxBkgColor: t["bg-raised"],
      labelBoxBorderColor: t["text-3"],
      labelTextColor: t["text-1"],
      loopTextColor: t["text-1"],
      activationBkgColor: t["bg-overlay"],
      activationBorderColor: t["text-3"],
      errorBkgColor: t["danger"],
      errorTextColor: t["danger-fg"],
      // 默认的浅灰光晕是给浅色底设计的,深色主题里像一圈白边
      dropShadow: "none",
    },
  };
}
