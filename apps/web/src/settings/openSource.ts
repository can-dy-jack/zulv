export type DependencyScope = "web" | "server" | "desktop" | "shared";

export type ReferencedProjectId =
  | "t3Code"
  | "obsidianPrism"
  | "devicon"
  | "simpleIcons"
  | "lobeIcons";

export interface ReferencedProject {
  readonly id: ReferencedProjectId;
  readonly name: string;
  readonly repo: string;
  readonly url: string;
  readonly license: string;
  readonly areas: ReadonlyArray<string>;
}

export interface OpenSourceDependency {
  /** 展示名；同仓库/同团队的多个包合并为一组时，用组名（如 "@dnd-kit"）。 */
  readonly name: string;
  /** 实际的 npm 包名；单包时就是 [name]，分组时列出组内所有包。 */
  readonly packages: ReadonlyArray<string>;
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
  {
    id: "lobeIcons",
    name: "Lobe Icons",
    repo: "lobehub/lobe-icons",
    url: "https://github.com/lobehub/lobe-icons",
    license: "MIT",
    areas: ["apps/web/src/assets/providers"],
  },
] as const;

/**
 * 本项目直接安装的第三方运行时依赖清单(按字母排序)。
 * 同一仓库/同一团队的多个包合并为一组展示，`packages` 列出组内所有包名。
 * `openSource.test.ts` 会对照仓库所有 package.json 校验,新增或移除依赖时同步更新这里。
 */
export const OPEN_SOURCE_DEPENDENCIES: ReadonlyArray<OpenSourceDependency> = [
  {
    name: "@dnd-kit",
    packages: ["@dnd-kit/core", "@dnd-kit/modifiers", "@dnd-kit/sortable", "@dnd-kit/utilities"],
    license: "MIT",
    url: "https://github.com/clauderic/dnd-kit",
    scopes: ["web"],
  },
  {
    name: "@fontsource-variable/inter",
    packages: ["@fontsource-variable/inter"],
    license: "OFL-1.1",
    url: "https://fontsource.org/fonts/inter",
    scopes: ["web"],
  },
  {
    name: "@lydell/node-pty",
    packages: ["@lydell/node-pty"],
    license: "MIT",
    url: "https://github.com/lydell/node-pty",
    scopes: ["server"],
  },
  {
    name: "@tanstack/react-router",
    packages: ["@tanstack/react-router"],
    license: "MIT",
    url: "https://tanstack.com/router",
    scopes: ["web"],
  },
  {
    name: "@visactor/vtable",
    packages: ["@visactor/vtable"],
    license: "MIT",
    url: "https://visactor.io/vtable",
    scopes: ["web"],
  },
  {
    name: "@xterm",
    packages: ["@xterm/xterm", "@xterm/addon-fit", "@xterm/addon-web-links"],
    license: "MIT",
    url: "https://github.com/xtermjs/xterm.js",
    scopes: ["web"],
  },
  {
    name: "cmdk",
    packages: ["cmdk"],
    license: "MIT",
    url: "https://github.com/pacocoursey/cmdk",
    scopes: ["web"],
  },
  {
    name: "dotenv",
    packages: ["dotenv"],
    license: "BSD-2-Clause",
    url: "https://github.com/motdotla/dotenv",
    scopes: ["shared"],
  },
  {
    name: "echarts",
    packages: ["echarts"],
    license: "Apache-2.0",
    url: "https://echarts.apache.org/",
    scopes: ["web"],
  },
  {
    name: "effect",
    packages: ["effect"],
    license: "MIT",
    url: "https://effect.website",
    scopes: ["server", "shared"],
  },
  {
    name: "electron",
    packages: ["electron"],
    license: "MIT",
    url: "https://github.com/electron/electron",
    scopes: ["desktop"],
  },
  {
    name: "highlight.js",
    packages: ["highlight.js"],
    license: "BSD-3-Clause",
    url: "https://highlightjs.org",
    scopes: ["web"],
  },
  {
    name: "i18next",
    packages: ["i18next", "react-i18next"],
    license: "MIT",
    url: "https://www.i18next.com",
    scopes: ["web"],
  },
  {
    name: "jieba-wasm",
    packages: ["jieba-wasm"],
    license: "MIT",
    url: "https://github.com/fengkx/jieba-wasm",
    scopes: ["server"],
  },
  {
    name: "katex",
    packages: ["katex"],
    license: "MIT",
    url: "https://katex.org",
    scopes: ["web"],
  },
  {
    name: "kubai-icons-react",
    packages: ["kubai-icons-react"],
    license: "MIT",
    url: "https://icons.kubai.design",
    scopes: ["web"],
  },
  {
    name: "lucide-react",
    packages: ["lucide-react"],
    license: "ISC",
    url: "https://lucide.dev",
    scopes: ["web"],
  },
  {
    name: "mermaid",
    packages: ["mermaid"],
    license: "MIT",
    url: "https://github.com/mermaid-js/mermaid",
    scopes: ["web"],
  },
  {
    name: "motion",
    packages: ["motion"],
    license: "MIT",
    url: "https://motion.dev",
    scopes: ["web"],
  },
  {
    name: "radix-ui",
    packages: ["radix-ui"],
    license: "MIT",
    url: "https://www.radix-ui.com/primitives",
    scopes: ["web"],
  },
  {
    name: "react",
    packages: ["react", "react-dom"],
    license: "MIT",
    url: "https://react.dev",
    scopes: ["web"],
  },
  {
    name: "react-colorful",
    packages: ["react-colorful"],
    license: "MIT",
    url: "https://github.com/omgovich/react-colorful",
    scopes: ["web"],
  },
  {
    name: "react-markdown",
    packages: ["react-markdown"],
    license: "MIT",
    url: "https://github.com/remarkjs/react-markdown",
    scopes: ["web"],
  },
  {
    name: "react-resizable-panels",
    packages: ["react-resizable-panels"],
    license: "MIT",
    url: "https://github.com/bvaughn/react-resizable-panels",
    scopes: ["web"],
  },
  {
    name: "react-responsive-masonry",
    packages: ["react-responsive-masonry"],
    license: "MIT",
    url: "https://github.com/cedricdelpoux/react-responsive-masonry",
    scopes: ["web"],
  },
  {
    name: "rehype-highlight",
    packages: ["rehype-highlight"],
    license: "MIT",
    url: "https://github.com/rehypejs/rehype-highlight",
    scopes: ["web"],
  },
  {
    name: "rehype-katex",
    packages: ["rehype-katex"],
    license: "MIT",
    url: "https://github.com/remarkjs/remark-math",
    scopes: ["web"],
  },
  {
    name: "remark-gfm",
    packages: ["remark-gfm"],
    license: "MIT",
    url: "https://github.com/remarkjs/remark-gfm",
    scopes: ["web"],
  },
  {
    name: "remark-math",
    packages: ["remark-math"],
    license: "MIT",
    url: "https://github.com/remarkjs/remark-math",
    scopes: ["web"],
  },
  {
    name: "ws",
    packages: ["ws"],
    license: "MIT",
    url: "https://github.com/websockets/ws",
    scopes: ["server"],
  },
  {
    name: "yaml",
    packages: ["yaml"],
    license: "ISC",
    url: "https://eemeli.org/yaml/",
    scopes: ["server"],
  },
] as const;
