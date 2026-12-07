import type { CSSProperties } from "react";
import styles from "./LanguageIcon.module.css";
import { languageIcon } from "./languageIcons.ts";

// 官方彩色图标原样当背景图画(不重新着色);没有自己颜色的纯黑标(rust、markdown)当遮罩,跟主题文字色
const ICON_URLS = import.meta.glob<string>("../assets/languages/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
});

/** 代码块顶栏里语言名前面的图标;认不出的语言不渲染。 */
export function LanguageIcon({
  language,
  size = "sm",
}: {
  readonly language: string | null;
  /** `lg` 给设置里的图标预览用。 */
  readonly size?: "sm" | "lg";
}) {
  const icon = languageIcon(language);
  const url = icon === null ? undefined : ICON_URLS[`../assets/languages/${icon.key}.svg`];
  if (icon === null || url === undefined) return null;
  return (
    <span
      className={styles.icon}
      data-language={icon.key}
      data-size={size}
      data-mono={icon.mono}
      style={{ "--icon-url": `url("${url}")` } as CSSProperties}
      aria-hidden
    />
  );
}
