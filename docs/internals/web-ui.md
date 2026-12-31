# Web 外观与交互原语

这篇管 `apps/web` 全局通用的东西:目录、主题 token、字体字号、按钮和浮层原语、动画、toast、报错兜底、分栏和侧栏、标题栏、设置页、快捷键、路由、图表。最要紧的边界:业务组件只用语义 token 和 `src/ui/` 里封装好的原语,不直接写颜色、字号,也不直接 import Radix、motion、ECharts。多语言见 [i18n.md](./i18n.md),桌面壳一侧的标题栏和拖拽区见 [desktop.md](./desktop.md)。

## 目录

- **按功能分组,`src` 根上只留入口。** 根上只有 `main.tsx`、`App.tsx`、`router.tsx`、`styles.css`,新文件放进最贴近的组:`thread/` 对话页,`composer/` 输入框,`panels/` 右侧面板,`sidebar/` 侧栏,`layout/` 标题栏和外壳布局,`state/` 服务端连接,`ui/` 交互原语和通用 hook,`theme/` 主题和字体,`errors/` 报错兜底,`commands/` 命令和快捷键;其余(`usage/`、`settings/`、`markdown/`、`browser/` 等)按名字对号入座。`markdown/plugins/` 放解析期的 remark/rehype 插件,`markdown/extensions/` 放渲染期扩展。
- **测试、CSS Module 和被测文件、组件放同一目录。**
- **文件名别和同目录的组件只差大小写。** macOS 文件系统不分大小写,`gitPanel.ts` 和 `GitPanel.tsx` 会让 `.module.css` 的类型找不到,纯逻辑换个名字(`gitRows.ts`)。

## 主题与颜色

- **颜色、圆角只用语义 token。** 写 `var(--bg-panel)`、`var(--radius-md)`,不写 hex。清单在 [`tokens.ts`](../../apps/web/src/theme/tokens.ts);与主题无关的值(字体、字号、间距、动效)在 [`base.css`](../../apps/web/src/theme/base.css)。
- **新增 token 要让每个内置主题都有值。** 完整定义的只有 `zulv-dark`、`zulv-light`,其余主题用 `deriveTheme` 从它们派生、缺的 token 继承过来,所以新 token 至少补这两份,再看派生主题继承来的值合不合适。`theme/theme.test.ts` 核对每个内置主题的每个 token 都非空。
- **新增主题是一个文件加一行登记。** 在 [`presets/`](../../apps/web/src/theme/presets) 下一个主题一个文件,在 `themes.ts` 的 `BUILTIN_THEMES` 登记;`themes.ts` 只做汇总。用户导入的主题走 `themeController.importTheme`。
- **强调色是覆盖层。** 用户自定义的强调色只派生 [`accent.ts`](../../apps/web/src/theme/accent.ts) 里 `ACCENT_TOKENS` 列出的那几个 token,以内联自定义属性盖在主题规则上;新增和强调色有关的 token 要同步这张表,否则换强调色时它不跟着变。
- **JS 里要具体颜色的读解析后的主题。** xterm、画布(VTable)这类不认 CSS 变量和 `color-mix()`,用 `useTheme().resolved` 里的值,不要去读计算样式。
- **Provider 图标分单色和彩色两种,画法不同。** 单色的(来自 ACP 官方 registry,`currentColor`)用 CSS mask 画、跟主题文字色走;彩色的放 `assets/providers/color/`,当背景图原样画、不跟主题走,所以里面不能用 `currentColor`(会变黑)。个别品牌自带的颜色是品牌数据,不是主题 token。按 agent 认品牌的规则和登记表在 [`providerBrand.ts`](../../apps/web/src/icons/providerBrand.ts),认不出的退回名字首字母。

### 质感约定

- **边框是半透明前景色。** 同一个边框 token 叠在画布、抬升表面、毛玻璃上都协调;写成不透明的灰,换一层底色就显得脏或断开。
- **表面只有"画布 / 抬升"两级。** 层级靠明度区分,不再加第三种底色;要区分的东西用边框和间距。`bg-sidebar` 写成盖在 `bg-app` 上的 rgba(深色主题常是 alpha 1),调深浅改 alpha。它半透明的那些主题里,吸顶 / 吸底的标题要垫一层 `bg-app`,否则下面滚过的行会透出来;设置里的侧栏坐在毛玻璃浮层上,所以另用 `bg-app` 和 `bg-raised` 混出不透明色。
- **强调色只给焦点、主操作和"正在运行"。** 标签、气泡不用 `accent-subtle`,用户气泡用 `bg-message`。
- **聚焦态是内缩 ring 或边框变色,不外扩光晕。**
- **浮层的轮廓由阴影给。** Dialog、Menu、Select 用 `composes` 引入 [`Popover.module.css`](../../apps/web/src/ui/Popover.module.css) 的 `.surface`(毛玻璃 + `shadow-popover`),不写 `border`:`--shadow-popover` 自带 1px 描边环,再加边框会出现双线。

## 字体与字号

- **组件只用 `--font-sans` / `--font-mono`。** 默认栈和用户自定义字体都由 [`fonts.ts`](../../apps/web/src/theme/fonts.ts) 拼到这两个变量里;zh-TW 另有一份默认栈,靠 `:lang(zh-TW)` 生效(所以 `<html lang>` 要对,见 [i18n.md](./i18n.md))。用户输入的字体名写进 CSS 前要去掉能逃出声明的字符。
- **字号分三层。** 刻度 `--fs-1…8` 只在 `base.css` 里,每档一张整数 px 表,换档就是换表;组件只用角色 token(`--font-size-xs/sm/base/lg/xl/display`、`--leading-base`、`--font-size-code`);侧栏、对话内容列、输入框挂 `data-density="compact"`,整组角色小一档。组件里不改写这些 token,要小一档就挂密度。
- **CSS 里不写 `font-size: Npx` / `line-height: Npx`。** 行高写成跟着字号走的 `calc(var(--font-size-sm) + 7px)`,定高控件(按钮、选择框、侧栏行)写 `calc(28px + var(--control-grow))`,否则换档后字变大、框不变。[`theme/fontScale.test.ts`](../../apps/web/src/theme/fontScale.test.ts) 扫全部样式文件拦这两条,也核对四档的刻度表写全。例外只有跟着图标尺寸走的首字母(`ProviderIcon`)。
- **图标尺寸不随档位变;整页缩放是浏览器 / 桌面版的缩放,和这个设置无关。**
- **xterm 不读 CSS。** 终端字号用 `terminalFontSize(...)` 按当前档位算,字体变化由终端组件订阅 `useFonts()` 自己更新并 refit。
- **字号档位会改标题栏控件的宽度。** 依赖它算尺寸的地方要订阅 `useFonts()` 重新渲染,比如侧栏的最小宽度([`ShellLayout.tsx`](../../apps/web/src/layout/ShellLayout.tsx))。

## 原语与动画

- **交互原语用 `radix-ui`,封装在 `src/ui/`,业务代码不直接 import Radix。** 对话框、菜单、Tooltip、Select 等都在这里;命令面板是 `cmdk`,也封装在 `ui/CommandPalette.tsx`。
- **按钮只用 [`ui/Button.tsx`](../../apps/web/src/ui/Button.tsx)。** 外观由 `variant` / `size` 决定,调用处的 `className` 只写布局(位置、边距、显隐),不覆盖颜色、尺寸、圆角。`base.css` 的全局 `button` 只是重置。形状和行为都不同的(侧栏线程行、设置导航、色板)才用裸 `<button>` 自己写样式。
- **简单过渡用 CSS,CSS 不好写的才用 `motion`。** hover 和状态过渡用 `--duration-*` / `--ease`;进场退出、列表增删、共享元素滑块用 [`ui/Motion.tsx`](../../apps/web/src/ui/Motion.tsx) 的封装,业务代码不直接 import `motion`。motion 只吃数字,读不了 CSS 变量,所以 `Motion.tsx` 里的时长和缓动常量要和 `base.css` 的 token 手动保持一致。`MotionProvider` 只挂一次,遵守系统的"减少动画"。
- **不对 `SplitPanel` 本身做 layout 动画。** 分栏的尺寸由拖拽实时驱动,动画会和拖拽抢同一个尺寸;面板只给内容做进场。
- **时间线只给新增的行播进场。** 打开线程时已有的历史不播,否则长对话一打开整屏都在动。

## 应用内提示(toast)

- **只用于当前位置没法显示结果的操作。** 顶栏按钮、快捷键、侧栏行按钮这类;失败统一走 [`ui/reportFailure.ts`](../../apps/web/src/ui/reportFailure.ts)。表单、面板里的错误照旧内联显示。业务代码调 [`ui/toastStore.ts`](../../apps/web/src/ui/toastStore.ts)(React 外也能调),重复触发传同一个 `id` 原地更新。

改 [`ui/Toast.tsx`](../../apps/web/src/ui/Toast.tsx) 时的坑(都来自 Radix Toast):

- **不做滑动关闭。** 错误文字要能拖选复制,滑动手势会把拖选当成关闭;所以 `onPointerMove` 里 `preventDefault`,不进入 Radix 的滑动判定。
- **`pointerEvents: auto` 必须是内联样式。** 打开模态弹窗时 Radix 会把弹窗之前就在的提示设成 `pointer-events: none`,写在 CSS 里盖不过它,结果提示点不到,点了反而关掉弹窗。文字可选同理要内联。
- **传给 Radix 的时长不能是 `Infinity`。** 它遇到 `Infinity` 直接返回、不清掉上一个定时器,一条提示改成"不自动消失"的错误后照样会被旧定时器关掉;用一个很大的有限值。
- **弹窗开着时新弹出的提示会先吃掉第一下 Esc。** 这是 Radix 的层级规则,接受。

## 报错兜底

三层,入口在 [`errors/`](../../apps/web/src/errors):

- **最外层**是 `main.tsx` 的 `ErrorBoundary` + `CrashPage`,"回到首页"是整页跳转,因为路由本身可能已经坏了。
- **路由里渲染出错**走 `router.tsx` 的 `defaultErrorComponent`,用同一个 `CrashPage`(这时路由还能用,回首页用路由跳转)。不要用 TanStack 自带的英文错误页。
- **局部**用 `PanelCrash`:右侧面板的当前标签页、对话时间线、设置页内容、用量页等各包了一层,出错只坏那一块。`resetKeys` 绑当前标签页 / 线程,换过去就自动复位。

约束:

- **新增的独立面板 / 大块对话框内容要自己包 `ErrorBoundary` + `PanelCrash`。** 外层兜底会把整个应用换成崩溃页,用户连别的线程都切不过去。粒度别细到每个组件,免得把真 bug 盖成一张张小卡片没人发现。
- **懒加载的代码块取不到时不当成 bug。** 多半是服务端更新后旧页面还开着,两种卡片都换成"应用刚更新过"、只给重新加载(`isChunkLoadError`)。
- **全局错误陷阱只记录不弹界面。** 没被接住的 `error` / `unhandledrejection` 很多是无害的,只留最近几条拼进"复制错误详情"。
- **错误详情只在本地复制、不上报,不含对话内容,地址里 `#` 之后的令牌要去掉。**
- **边界组件没有 DOM 测试环境。** 改它们要在真实浏览器里故意抛错验证;纯逻辑的测试在 `crash.test.ts`。

## 分栏与侧栏

- **可拖分栏用 [`ui/Resizable.tsx`](../../apps/web/src/ui/Resizable.tsx)(`react-resizable-panels`),布局按 group id 记在本机。** 同一个 id 共用一份记忆。
- **条件渲染的面板要把当前存在的 id 列进 `panelIds`。** 否则记忆的布局和实际的面板对不上,尺寸会套错。
- **按钮触发的收起 / 展开要用 `withUserIntent` 包一层。** 库只把拖拽和键盘当用户操作;窗口缩放、窗口太窄被迫收起这类变化故意不记,否则会把被挤坏的布局存下来。
- **主界面和用量页共用同一份外壳布局。** 两处都用 [`ShellLayout.tsx`](../../apps/web/src/layout/ShellLayout.tsx),侧栏宽度一致,在哪拖另一处都跟着变;用量页的侧栏不可收起。新的"左侧栏 + 主区"页面也用它,别另起一个 group id。
- **侧栏最窄宽度要放得下标题栏控件。** 它等于左上角让给窗口控件的宽度 + 标题栏控件宽度 + 搜索按钮,在 `ShellLayout.tsx` 里算。
- **侧栏只能有一个滚动区。** 对话列表和底部"已收纳"在同一个 `.list` 里滚([`Sidebar.module.css`](../../apps/web/src/sidebar/Sidebar.module.css))。"已收纳"的标题靠 `position: sticky; bottom: 0` 吸在可见区底部,sticky 只在父元素范围内生效,所以它必须是滚动区的直接子元素,中间那层包装是 `display: contents`。
- **侧栏 `.root` 必须带 `min-height: 0`。** 面板容器是 `overflow: auto` 的 flex 列,flex 子项的 `min-height` 默认是 `auto`,会被内容撑开;撑开后整条侧栏连顶部工具行和搜索行一起跟着面板滚,还会多一根滚动条。同样的结构(可滚面板里的 flex 列)都要加。

## 标题栏

桌面版的标题栏是网页自己画的顶行,`public/shell-boot.js` 首帧前按 UA 设 `<html data-titlebar>`:macOS 是 `inset`(左上角红绿灯),Windows 是 `overlay`(Window Controls Overlay,右上角是系统画的最小化 / 最大化 / 关闭)。Linux 是系统边框。拖拽区只有一层、按文档顺序叠加的规则见 [desktop.md](./desktop.md)。

- **标题栏控件必须渲染在所有拖拽区之后,按钮带 `no-drag`。** [`layout/Titlebar.tsx`](../../apps/web/src/layout/Titlebar.tsx) 浮在拖拽区上面,但 Electron 不看 z-index,只认文档顺序。
- **`--traffic-light-width` 在两个平台上意思一样:左上角让给窗口自身控件的宽度。** macOS 是红绿灯,Windows 是应用菜单按钮,所以各处给红绿灯让位的写法在 Windows 上自动让给菜单按钮。
- **贴着窗口右上角的东西要让出 `--window-controls-width`。** Windows 上那里是系统按钮。线程页右上角的控件把它算进自己的宽度,下面的顶栏按 `--panel-controls-width` 让位时就一起让开了;用量页、提示词库页的顶行,图片查看器的顶栏,连接横幅各自加了它。新增贴右上角的顶行也要加;离顶超过标题栏高度的对话框不用。
- **应用菜单按钮不看连接状态。** [`WindowMenuButton.tsx`](../../apps/web/src/layout/WindowMenuButton.tsx) 在服务端连不上时也要能点开"打开日志目录"。
- **系统按钮的颜色由网页报给主进程。** 桌面壳没有 preload,网页经 `window.open("zulv-titlebar://…")` 传动作(`@zulv/shared/titlebar`),[`windowControls.ts`](../../apps/web/src/layout/windowControls.ts) 在换主题、页面缩放、换屏幕时按主题报底色和符号色。主进程把底色设成透明但保留 RGB:按钮底下露出网页,对话框遮罩也盖得过去;系统按钮的悬停深浅按这个 RGB 算,浅色主题要给浅色 RGB 才有深色的悬停底;别用 `rgba(0,0,0,0)`,有报告说它等于没设。

## 设置页、快捷键、路由

- **新增设置页改三处。** [`settings/SettingsDialog.tsx`](../../apps/web/src/settings/SettingsDialog.tsx) 的 `GROUPS` 加一项,`settings/openSettings.ts` 的 `SettingsPageId` 加 id,三份语言补 `settings.pages.*`。要 admin 权限的页标 `adminOnly`,只给 dev 渠道看的组标 `devOnly`。行和卡片原语在 `settings/primitives.tsx`。
- **给 Markdown 渲染新增任何支持,都要在 Markdown 预览页补用例。** 示例文档在 `settings/markdownPreviewSample.ts`,用对话同款的渲染组件,分整篇渲染和流式分块两条路径;`markdownPreviewSample.test.ts` 核对两份示例都还能走到各自的路径。
- **快捷键只在 [`packages/shared/src/shortcuts.ts`](../../packages/shared/src/shortcuts.ts) 的 `SHORTCUTS` 里登记。** 命令 id 就是键;设置里的快捷键页、桌面版的应用菜单、内置浏览器的 webview 都读这张表。表里只放键位,显示名按 id 翻译。
- **不用 alt 组合。** macOS 上 alt 会改变 `event.key`,匹配不上。
- **命令随组件存在。** 组件用 `useCommands` 注册,卸载就消失;全局只有 `App` 里一个 `useShortcutHost()` 监听([`commands/registry.ts`](../../apps/web/src/commands/registry.ts))。有对话框打开时快捷键不穿透,命令面板自己除外。
- **路由走 browser history 的 path,不用 hash。** 地址里的 `#token=` / `#pair=` 是登录凭据,由 `state/runtime.ts` 读完即清,hash 路由会和它冲突。新增页面在 [`router.tsx`](../../apps/web/src/router.tsx) 加路由;服务端对没有扩展名的路径回退到 `index.html`(`apps/server/src/api/ws.ts` 的 `serveStatic`),所以新路由不能带扩展名。

## 图表

- **ECharts 只在懒加载边界内引用。** 全量 `echarts` 很大,引到首屏会拖慢每一次打开;[`ui/charts/chartCore.ts`](../../apps/web/src/ui/charts/chartCore.ts) 只按需注册用到的图形、组件和 SVG 渲染器,用到图表的页面经 `lazy()` 加载。新增图形或组件在 `chartCore.ts` 注册,不要从别处 import `echarts`。透视表的 VTable 同理只在懒加载的组件里用。
- **实例、尺寸和销毁由 [`ui/charts/Chart.tsx`](../../apps/web/src/ui/charts/Chart.tsx) 管。** 外层 CSS 定尺寸,换配置不重建实例;主题、字体和减少动画偏好由 `chartTheme.ts` 读。用量页的具体约定见 [usage.md](./usage.md)。

## CSP 与首帧脚本

- **网页的 CSP 不允许内联脚本,也不放行 WASM。** 策略在 `apps/server/src/api/ws.ts`,只有 `script-src 'self'`。首帧要跑的脚本放 `public/` 下的独立文件(`theme-boot.js` 设主题、字号档位和 `<html lang>`,`shell-boot.js` 设标题栏模式);要 WASM 的(比如中文分词)放服务端。样式允许内联(xterm 需要)。
- **首帧脚本和各自的 controller 读同一份本机偏好。** 改偏好的存储键或格式时,`theme-boot.js` 要一起改,否则首帧先按旧值画、加载后再跳。
