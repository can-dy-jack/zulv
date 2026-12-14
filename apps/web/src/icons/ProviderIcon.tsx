import type { AgentInfo } from "@zulv/contracts";
import type { CSSProperties } from "react";
import { brandColorOf, brandKeyOf } from "./providerBrand.ts";
import styles from "./ProviderIcon.module.css";

// 单色品牌图标(currentColor)作为遮罩画出来,颜色跟主题走
const ICON_URLS = import.meta.glob<string>("../assets/providers/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
});

// 官方的彩色图标(带底色、渐变)原样当背景图画出来,优先于单色的;里面不能用 currentColor
const COLOR_ICON_URLS = import.meta.glob<string>("../assets/providers/color/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
});

const colorUrlOf = (key: string): string | undefined =>
  COLOR_ICON_URLS[`../assets/providers/color/${key}.svg`];
const urlOf = (key: string): string | undefined => ICON_URLS[`../assets/providers/${key}.svg`];

interface ProviderIconProps {
  readonly agent: Pick<AgentInfo, "id" | "name" | "command">;
  readonly size?: "xs" | "sm" | "md" | "lg" | "xl";
}

/** Provider 的图标:认得出的显示品牌图标,认不出的(自定义命令、演示)显示名字首字母。 */
export function ProviderIcon({ agent, size = "sm" }: ProviderIconProps) {
  const key = brandKeyOf(agent);
  const colorUrl = key === null ? undefined : colorUrlOf(key);
  if (key !== null && colorUrl !== undefined)
    return (
      <span
        className={styles.brandColor}
        data-size={size}
        data-brand={key}
        style={{ "--icon-url": `url("${colorUrl}")` } as CSSProperties}
        aria-hidden
      />
    );
  const url = key === null ? undefined : urlOf(key);
  if (key !== null && url !== undefined) {
    const color = brandColorOf(key);
    return (
      <span
        className={styles.brand}
        data-size={size}
        data-brand={key}
        style={{ "--icon-url": `url("${url}")`, ...(color ? { color } : {}) } as CSSProperties}
        aria-hidden
      />
    );
  }
  const first = agent.name.trim().codePointAt(0);
  const letter = first === undefined ? "?" : String.fromCodePoint(first).toUpperCase();
  return (
    <span className={styles.root} data-size={size} aria-hidden>
      {letter}
    </span>
  );
}
