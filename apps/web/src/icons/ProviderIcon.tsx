import type { AgentInfo } from "@zulv/contracts";
import type { CSSProperties } from "react";
import { BRAND_KEYS, brandColorOf, brandKeyOf, parseAgentIcon } from "./providerBrand.ts";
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

/** 图标选择器里能选的品牌:有图标文件的。 */
export const selectableBrandKeys = (): string[] =>
  BRAND_KEYS.filter((key) => colorUrlOf(key) !== undefined || urlOf(key) !== undefined);

interface ProviderIconProps {
  readonly agent: Pick<AgentInfo, "id" | "name" | "command"> & { readonly icon?: string };
  readonly size?: "xs" | "sm" | "md" | "lg" | "xl";
}

/** 这个 Provider 该画哪个图标。画布和图表里不能用下面的组件,按它自己画。 */
export type ProviderIconSource =
  | { readonly kind: "upload"; readonly url: string }
  | { readonly kind: "color"; readonly key: string; readonly url: string }
  | {
      readonly kind: "mono";
      readonly key: string;
      readonly url: string;
      readonly color: string | undefined;
    }
  | { readonly kind: "letter"; readonly letter: string };

/** 用户指定的优先(内置品牌或上传的图片);否则认得出的用品牌图标(彩色优先),认不出的(自定义命令、演示)用名字首字母。 */
export function providerIconSource(agent: ProviderIconProps["agent"]): ProviderIconSource {
  const chosen = parseAgentIcon(agent.icon);
  if (chosen?.kind === "image") return { kind: "upload", url: chosen.url };
  const key = chosen?.kind === "brand" ? chosen.key : brandKeyOf(agent);
  if (key !== null) {
    const colorUrl = colorUrlOf(key);
    if (colorUrl !== undefined) return { kind: "color", key, url: colorUrl };
    const url = urlOf(key);
    if (url !== undefined) return { kind: "mono", key, url, color: brandColorOf(key) };
  }
  const first = agent.name.trim().codePointAt(0);
  const letter = first === undefined ? "?" : String.fromCodePoint(first).toUpperCase();
  return { kind: "letter", letter };
}

/** Provider 的图标,选哪个见 `providerIconSource`。 */
export function ProviderIcon({ agent, size = "sm" }: ProviderIconProps) {
  const source = providerIconSource(agent);
  if (source.kind === "letter")
    return (
      <span className={styles.root} data-size={size} aria-hidden>
        {source.letter}
      </span>
    );
  const color = source.kind === "mono" ? source.color : undefined;
  return (
    <span
      className={
        source.kind === "upload"
          ? styles.upload
          : source.kind === "color"
            ? styles.brandColor
            : styles.brand
      }
      data-size={size}
      data-brand={source.kind === "upload" ? undefined : source.key}
      style={{ "--icon-url": `url("${source.url}")`, ...(color ? { color } : {}) } as CSSProperties}
      aria-hidden
    />
  );
}
