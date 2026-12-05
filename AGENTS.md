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
- 新增主题 = 在 `themes.ts` 里 `deriveTheme(zulvDark, {...})` 并加进 `BUILTIN_THEMES`;用户自定义主题走 `themeController.importTheme`。
- CSP 不允许内联脚本:首帧脚本放 `public/theme-boot.js`。
- macOS 桌面版用 `hiddenInset` 标题栏(`apps/desktop/src/main.ts`):`public/shell-boot.js` 在 Electron+macOS 下设 `<html data-titlebar="inset">`,`--titlebar-inset` 随之为 40px、红绿灯占 `--traffic-light-width`。顶部区域(侧栏顶、线程头、diff 头、连接横幅)在 `base.css` 里声明为拖拽区,按钮/输入框等默认 `no-drag`;自定义的可点击元素要加 `no-drag` 类。Chromium 的拖拽区不看 z-index,浮层(Dialog 遮罩等)盖在拖拽区上时点击仍会被拖拽区吃掉,新做浮层时要注意。
