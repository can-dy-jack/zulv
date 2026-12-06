import type { AgentInfo } from "@zulv/contracts";
import type { CSSProperties } from "react";
import { brandColorOf, brandKeyOf } from "./providerBrand.ts";
import styles from "./ProviderIcon.module.css";

// 品牌图标是单色的(currentColor),作为遮罩画出来,颜色跟主题走
const ICON_URLS = import.meta.glob<string>("./assets/providers/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
});

const urlOf = (key: string): string | undefined => ICON_URLS[`./assets/providers/${key}.svg`];

interface ProviderIconProps {
  readonly agent: Pick<AgentInfo, "id" | "name" | "command">;
  readonly size?: "sm" | "md" | "lg";
}

/** Provider 的图标:认得出的显示品牌图标,认不出的(自定义命令、演示)显示名字首字母。 */
export function ProviderIcon({ agent, size = "sm" }: ProviderIconProps) {
  const key = brandKeyOf(agent);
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
