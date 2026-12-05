<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

# Web UI 主题约定(apps/web)

- 颜色、圆角只能用语义 token(`var(--bg-panel)`、`var(--accent)`、`var(--radius-md)`),不要写 hex。token 清单在 `src/theme/tokens.ts`,新增 token 要同时补全 `src/theme/themes.ts` 里所有内置主题。
- 与主题无关的值(字体、字号、间距、动效)在 `src/theme/base.css`。新组件用 CSS Modules(`*.module.css`);交互原语(Dialog、Menu、Tooltip 等)用 `radix-ui`,封装在 `src/ui/` 里,业务代码不直接 import Radix。
- JS 侧需要具体颜色的(xterm)用 `useTheme().resolved.terminal`,不要读 CSS 变量。
- 新增主题 = 在 `themes.ts` 里 `deriveTheme(zulvDark, {...})` 并加进 `BUILTIN_THEMES`;用户自定义主题走 `themeController.importTheme`。强调色可单独自定义:`themeController.setAccent("#rrggbb")` 存在偏好里,由 `theme/accent.ts` 的 `deriveAccentTokens` 派生 `ACCENT_TOKENS` 那几个 token,以内联自定义属性覆盖主题规则;新增强调色相关 token 时要同步 `ACCENT_TOKENS`。
- CSP 不允许内联脚本:首帧脚本放 `public/theme-boot.js`。
- macOS 桌面版用 `hiddenInset` 标题栏(`apps/desktop/src/main.ts`):`public/shell-boot.js` 在 Electron+macOS 下设 `<html data-titlebar="inset">`,`--titlebar-inset` 随之为 40px、红绿灯占 `--traffic-light-width`。整条顶部工具行只有一个拖拽层 `.titlebar-drag`(`App.tsx` 里第一个渲染,`base.css` 声明),各面板的顶栏自己不声明拖拽。Chromium 的拖拽区不看 z-index、只按文档顺序叠加:后出现的 `no-drag` 才能挖掉它,所以按钮/输入框默认 `no-drag`,自定义的可点击元素、分隔条、浮层(Dialog 遮罩、Menu)都要带 `no-drag` 类。
- 可拖拽分栏用 `react-resizable-panels`,封装在 `src/ui/Resizable.tsx`(`SplitGroup`/`SplitPanel`/`SplitHandle`),布局按 group id 记在 localStorage(`zulv.layout.*`)。条件渲染的面板要把当前存在的 id 列进 `panelIds`。侧栏是外壳 group 里的可收起面板,收起/展开用 `withUserIntent` 包一层才会被记住(窗口缩放引起的变化故意不记)。对话框/菜单在 `src/ui/Dialog.tsx`、`src/ui/Menu.tsx`。命令面板用 `cmdk`,封装在 `src/ui/CommandPalette.tsx`。浮层(Dialog、Menu、Select)共用 `ui/Popover.module.css` 的 `.surface`(`composes` 引入):不写 `border`,轮廓由主题的 `--shadow-popover` 提供(它自带 1px 描边环)。
- 快捷键和命令面板:快捷键只在 `src/commands/shortcuts.ts` 的 `SHORTCUTS` 表里登记(命令 id 即键,设置里的“快捷键”页也读它);组件用 `useCommands([...])` 注册命令(渲染着才存在,线程页卸载后命令消失),`App` 里的 `useShortcutHost()` 统一监听;有对话框打开时快捷键不穿透(命令面板自己除外)。新增快捷键别用 alt 组合。
- 路由用 TanStack Router(code-based,`src/router.tsx`),走 browser history 的 path(`/`、`/threads/$threadId`),不用 hash:`#token=`/`#pair=` 由 `runtime.ts` 读完即清。新增页面 = 在 `router.tsx` 加路由;服务端对没有扩展名的路径回退到 `index.html`(`apps/server/src/ws.ts` 的 `serveStatic`)。
- 标题栏控件(收起侧栏、应用名、前进/后退)在 `src/Titlebar.tsx`,浮在顶部拖拽区之上:Electron 按文档顺序叠加拖拽/no-drag 区域,所以它必须渲染在所有拖拽区之后,按钮要带 `no-drag`。
