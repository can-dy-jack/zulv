import { isScratchProject, type Project } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { loadProjectIcon } from "../icons/ProjectIcon.tsx";
import { projectMonogram } from "../icons/projectMonogram.ts";
import { providerIconSource } from "../icons/ProviderIcon.tsx";
import { useProjects } from "../state/hooks.ts";
import { useTheme } from "../theme/index.ts";
import type { ThemeTokens } from "../theme/tokens.ts";
import { mixColors } from "./canvasColor.ts";
import type { UsageMark } from "./usageMark.tsx";

// ECharts 和 VTable 只认图片,用不了图标组件的 CSS 遮罩和 DOM。
// 单色品牌图标要拿到源码,把 currentColor 换成实际颜色。只在懒加载的图表里引用,不进首屏。
const SOURCES = import.meta.glob<string>("../assets/providers/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

// lucide 的 folder 和 message-square-dashed,和界面上用的是同一个图形
const FOLDER = [
  "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
];
const SCRATCH = [
  "M14 3h2",
  "M16 19h-2",
  "M2 12v-2",
  "M2 16v5.286a.71.71 0 0 0 1.212.502l1.149-1.149",
  "M20 19a2 2 0 0 0 2-2v-1",
  "M22 10v2",
  "M22 6V5a2 2 0 0 0-2-2",
  "M4 3a2 2 0 0 0-2 2v1",
  "M8 19h2",
  "M8 3h2",
];

const dataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

const drawing = (body: string, viewBox = "0 0 16 16") =>
  dataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="${viewBox}">${body}</svg>`,
  );

const lineIcon = (paths: ReadonlyArray<string>, color: string) =>
  drawing(
    `<g fill="none" stroke="${color}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths.map((d) => `<path d="${d}"/>`).join("")}</g>`,
    "0 0 24 24",
  );

const letter = (char: string, color: string) =>
  `<text x="8" y="8" dy="0.36em" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" font-weight="600" fill="${color}">${char.replace("&", "&amp;").replace("<", "&lt;")}</text>`;

function agentImage(
  agent: Extract<UsageMark, { kind: "agent" }>["agent"],
  tokens: ThemeTokens,
): string {
  const source = providerIconSource(agent);
  if (source.kind === "upload" || source.kind === "color") return source.url;
  if (source.kind === "mono") {
    const svg = SOURCES[`../assets/providers/${source.key}.svg`]!;
    return dataUrl(svg.replaceAll("currentColor", source.color ?? tokens["text-1"]));
  }
  return drawing(
    `<rect width="16" height="16" rx="4" fill="${tokens["bg-active"]}"/>${letter(source.letter, tokens["text-2"])}`,
  );
}

/** 没有图标的项目画单字徽章,配色和 ProjectIcon.module.css 的 `.monogram` 一致。 */
function monogramImage(project: Project, tokens: ThemeTokens, dark: boolean): string {
  const { char, toneVar } = projectMonogram(project);
  const tone = tokens[toneVar.slice(2) as keyof ThemeTokens];
  const [fill, ring, ink] = dark ? [0.18, 0.28, 0.86] : [0.14, 0.22, 0.82];
  return drawing(
    `<rect x="0.5" y="0.5" width="15" height="15" rx="4" fill="${tone}" fill-opacity="${fill}" stroke="${tone}" stroke-opacity="${ring}"/>${letter(char, mixColors(tokens["text-1"], tone, ink))}`,
  );
}

/** 按图标数据取图片地址;项目自己的图标取回来之后返回的函数会换一个。 */
export function useMarkImages(): (mark: UsageMark | undefined) => string | undefined {
  const { tokens, colorScheme } = useTheme().resolved;
  const projects = useProjects();
  const [icons, setIcons] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      projects
        .filter((project) => !isScratchProject(project))
        .map(async (project) => [project.id, await loadProjectIcon(project)] as const),
    ).then((loaded) => {
      if (cancelled) return;
      const next = new Map(
        loaded.filter((entry): entry is readonly [string, string] => entry[1] !== null),
      );
      setIcons((current) =>
        current.size === next.size && [...next].every(([id, url]) => current.get(id) === url)
          ? current
          : next,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [projects]);
  return useCallback(
    (mark) => {
      if (mark === undefined) return undefined;
      if (mark.kind === "agent") return agentImage(mark.agent, tokens);
      const { project } = mark;
      if (project === null) return lineIcon(FOLDER, tokens["text-3"]);
      if (isScratchProject(project)) return lineIcon(SCRATCH, tokens["text-2"]);
      return icons.get(project.id) ?? monogramImage(project, tokens, colorScheme === "dark");
    },
    [tokens, colorScheme, icons],
  );
}

export function iconElement(src: string, className: string | undefined): HTMLImageElement {
  const image = document.createElement("img");
  image.src = src;
  image.alt = "";
  if (className !== undefined) image.className = className;
  return image;
}

/** ECharts 图例:名字前用富文本背景图画图标,色块照旧。`images` 是图例名到图片地址。 */
export function legendIcons(images: ReadonlyMap<string, string | undefined>) {
  const rich: Record<
    string,
    { width: number; height: number; backgroundColor: { image: string } }
  > = {};
  const styleOf = new Map<string, string>();
  for (const [name, image] of images) {
    if (image === undefined) continue;
    const style = `icon${styleOf.size}`;
    styleOf.set(name, style);
    rich[style] = { width: 12, height: 12, backgroundColor: { image } };
  }
  return {
    rich,
    formatter: (name: string) => {
      const style = styleOf.get(name);
      return style === undefined ? name : `{${style}|} ${name}`;
    },
  };
}
