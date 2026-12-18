export type DependencyScope = "web" | "server" | "desktop" | "shared";

export type ReferencedProjectId = "t3Code" | "obsidianPrism" | "devicon" | "simpleIcons";

export interface ReferencedProject {
  readonly id: ReferencedProjectId;
  readonly name: string;
  readonly repo: string;
  readonly url: string;
  readonly license: string;
  readonly areas: ReadonlyArray<string>;
}

export interface OpenSourceDependency {
  readonly name: string;
  readonly license: string;
  readonly url: string;
  readonly scopes: ReadonlyArray<DependencyScope>;
}

/**
 * 参考过的开源项目(只借鉴或移植了其中部分代码/图标资源,未作为 npm 依赖引入)。
 * 后续新增参考项目时,在这里加一条并在三份 locale 的 `openSource.referenced` 补说明即可。
 */
export const REFERENCED_PROJECTS: ReadonlyArray<ReferencedProject> = [
  {
    id: "t3Code",
    name: "T3 Code",
    repo: "pingdotgg/t3code",
    url: "https://github.com/pingdotgg/t3code",
    license: "MIT",
    areas: ["apps/server/src/orchestration", "apps/server/src/provider", "apps/web/src"],
  },
  {
    id: "obsidianPrism",
    name: "Obsidian Prism",
    repo: "RMvdesi/obsidian-prism",
    url: "https://github.com/RMvdesi/obsidian-prism",
    license: "GPL-3.0",
    areas: ["apps/web/src/agents/effort"],
  },
  {
    id: "devicon",
    name: "Devicon",
    repo: "devicons/devicon",
    url: "https://github.com/devicons/devicon",
    license: "MIT",
    areas: ["apps/web/src/assets/languages"],
  },
  {
    id: "simpleIcons",
    name: "Simple Icons",
    repo: "simple-icons/simple-icons",
    url: "https://github.com/simple-icons/simple-icons",
    license: "CC0-1.0",
    areas: ["apps/web/src/assets/languages/mermaid.svg"],
  },
] as const;

/**
 * 本项目直接安装的第三方运行时依赖清单(按字母排序)。
 * `openSource.test.ts` 会对照仓库所有 package.json 校验,新增或移除依赖时同步更新这里。
 */
export const OPEN_SOURCE_DEPENDENCIES: ReadonlyArray<OpenSourceDependency> = [
  {
    name: "@dnd-kit/core",
    license: "MIT",
    url: "https://github.com/clauderic/dnd-kit",
    scopes: ["web"],
  },
  {
    name: "@dnd-kit/modifiers",
    license: "MIT",
    url: "https://github.com/clauderic/dnd-kit",
    scopes: ["web"],
  },
  {
    name: "@dnd-kit/sortable",
    license: "MIT",
    url: "https://github.com/clauderic/dnd-kit",
    scopes: ["web"],
  },
  {
    name: "@dnd-kit/utilities",
    license: "MIT",
    url: "https://github.com/clauderic/dnd-kit",
    scopes: ["web"],
  },
  {
    name: "@fontsource-variable/inter",
    license: "OFL-1.1",
    url: "https://fontsource.org/fonts/inter",
    scopes: ["web"],
  },
  {
    name: "@lydell/node-pty",
    license: "MIT",
    url: "https://github.com/lydell/node-pty",
    scopes: ["server"],
  },
  {
    name: "@tanstack/react-router",
    license: "MIT",
    url: "https://tanstack.com/router",
    scopes: ["web"],
  },
  {
    name: "@visactor/vtable",
    license: "MIT",
    url: "https://visactor.io/vtable",
    scopes: ["web"],
  },
  {
    name: "@xterm/addon-fit",
    license: "MIT",
    url: "https://github.com/xtermjs/xterm.js",
    scopes: ["web"],
  },
  {
    name: "@xterm/addon-web-links",
    license: "MIT",
    url: "https://github.com/xtermjs/xterm.js",
    scopes: ["web"],
  },
  {
    name: "@xterm/xterm",
    license: "MIT",
    url: "https://github.com/xtermjs/xterm.js",
    scopes: ["web"],
  },
  {
    name: "cmdk",
    license: "MIT",
    url: "https://github.com/pacocoursey/cmdk",
    scopes: ["web"],
  },
  {
    name: "dotenv",
    license: "BSD-2-Clause",
    url: "https://github.com/motdotla/dotenv",
    scopes: ["shared"],
  },
  {
    name: "echarts",
    license: "Apache-2.0",
    url: "https://echarts.apache.org/",
    scopes: ["web"],
  },
  {
    name: "effect",
    license: "MIT",
    url: "https://effect.website",
    scopes: ["server", "shared"],
  },
  {
    name: "electron",
    license: "MIT",
    url: "https://github.com/electron/electron",
    scopes: ["desktop"],
  },
  {
    name: "highlight.js",
    license: "BSD-3-Clause",
    url: "https://highlightjs.org",
    scopes: ["web"],
  },
  {
    name: "i18next",
    license: "MIT",
    url: "https://www.i18next.com",
    scopes: ["web"],
  },
  {
    name: "katex",
    license: "MIT",
    url: "https://katex.org",
    scopes: ["web"],
  },
  {
    name: "lucide-react",
    license: "ISC",
    url: "https://lucide.dev",
    scopes: ["web"],
  },
  {
    name: "mermaid",
    license: "MIT",
    url: "https://github.com/mermaid-js/mermaid",
    scopes: ["web"],
  },
  {
    name: "motion",
    license: "MIT",
    url: "https://motion.dev",
    scopes: ["web"],
  },
  {
    name: "radix-ui",
    license: "MIT",
    url: "https://www.radix-ui.com/primitives",
    scopes: ["web"],
  },
  {
    name: "react",
    license: "MIT",
    url: "https://react.dev",
    scopes: ["web"],
  },
  {
    name: "react-colorful",
    license: "MIT",
    url: "https://github.com/omgovich/react-colorful",
    scopes: ["web"],
  },
  {
    name: "react-dom",
    license: "MIT",
    url: "https://react.dev",
    scopes: ["web"],
  },
  {
    name: "react-i18next",
    license: "MIT",
    url: "https://github.com/i18next/react-i18next",
    scopes: ["web"],
  },
  {
    name: "react-markdown",
    license: "MIT",
    url: "https://github.com/remarkjs/react-markdown",
    scopes: ["web"],
  },
  {
    name: "react-resizable-panels",
    license: "MIT",
    url: "https://github.com/bvaughn/react-resizable-panels",
    scopes: ["web"],
  },
  {
    name: "react-responsive-masonry",
    license: "MIT",
    url: "https://github.com/cedricdelpoux/react-responsive-masonry",
    scopes: ["web"],
  },
  {
    name: "rehype-highlight",
    license: "MIT",
    url: "https://github.com/rehypejs/rehype-highlight",
    scopes: ["web"],
  },
  {
    name: "rehype-katex",
    license: "MIT",
    url: "https://github.com/remarkjs/remark-math",
    scopes: ["web"],
  },
  {
    name: "remark-gfm",
    license: "MIT",
    url: "https://github.com/remarkjs/remark-gfm",
    scopes: ["web"],
  },
  {
    name: "remark-math",
    license: "MIT",
    url: "https://github.com/remarkjs/remark-math",
    scopes: ["web"],
  },
  {
    name: "ws",
    license: "MIT",
    url: "https://github.com/websockets/ws",
    scopes: ["server"],
  },
] as const;
