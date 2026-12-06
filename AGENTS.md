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
- 质感约定:边框 token 是半透明前景色(不要写不透明的边框色);表面只有"画布 / 抬升"两级(`bg-sidebar` 是盖在 `bg-app` 上的半透明色,不是不透明色:改灰度调 alpha,别写死 hex;设置里的侧栏因为坐在毛玻璃浮层上,另用 `bg-app` 和 `bg-raised` 混出不透明色);用户气泡用 `bg-message`,强调色只留给焦点、主操作和"正在运行",标签、气泡不要用 `accent-subtle`。浮层表面(`ui/Popover.module.css` 的 `.surface`)是毛玻璃(`bg-glass` + blur),阴影用 `shadow-popover`(多层 + 描边环 + 顶部内高光);主按钮用 `shadow-control`,输入区用 `shadow-composer`。聚焦态是内缩 ring 或边框变色,不要外扩光晕。默认深色是中性近黑,原来的海军蓝配色是 `zulv-navy`。
- 按钮只用 `src/ui/Button.tsx`(`variant`:primary/outline/ghost/danger,`size`:xs/sm/md/lg,`icon`/`round`),调用处的 `className` 只写布局(位置、边距、显隐),不要覆盖颜色、尺寸、圆角;`base.css` 里的全局 `button` 只是重置。语义行(侧栏线程、设置导航)和色板这类形状行为不同的才用裸 `<button>`,自己写样式。
- 字体:默认栈是 `base.css` 的 `--font-sans-default` / `--font-mono-default`(界面字体 Inter Variable 由 `@fontsource-variable/inter` 在 `main.tsx` 引入,macOS 上排在 `-apple-system` 后面所以实际用系统字体;zh-TW 另有一份字形不同的 sans 默认栈),组件只用 `--font-sans` / `--font-mono`。用户在 设置 → 外观 里自定义的字体由 `theme/fonts.ts` 的 `fontController` 存在偏好里(`zulv.fonts`),写成 `--font-sans-custom` / `--font-mono-custom` 内联属性,后面接默认栈作后备;输入会去掉能逃出 CSS 声明的字符。xterm 不读 CSS 变量的变化,`TerminalPanel` 订阅 `useFonts().code` 自己更新并 refit。
- CSP 不允许内联脚本:首帧脚本放 `public/theme-boot.js`。
- macOS 桌面版用 `hiddenInset` 标题栏(`apps/desktop/src/main.ts`):`public/shell-boot.js` 在 Electron+macOS 下设 `<html data-titlebar="inset">`,`--titlebar-inset` 随之为 40px、红绿灯占 `--traffic-light-width`。整条顶部工具行只有一个拖拽层 `.titlebar-drag`(`App.tsx` 里第一个渲染,`base.css` 声明),各面板的顶栏自己不声明拖拽。Chromium 的拖拽区不看 z-index、只按文档顺序叠加:后出现的 `no-drag` 才能挖掉它,所以按钮/输入框默认 `no-drag`,自定义的可点击元素、分隔条、浮层(Dialog 遮罩、Menu)都要带 `no-drag` 类。
- 可拖拽分栏用 `react-resizable-panels`,封装在 `src/ui/Resizable.tsx`(`SplitGroup`/`SplitPanel`/`SplitHandle`),布局按 group id 记在 localStorage(`zulv.layout.*`)。条件渲染的面板要把当前存在的 id 列进 `panelIds`。侧栏是外壳 group 里的可收起面板,收起/展开用 `withUserIntent` 包一层才会被记住(窗口缩放引起的变化故意不记)。对话框/菜单在 `src/ui/Dialog.tsx`、`src/ui/Menu.tsx`。命令面板用 `cmdk`,封装在 `src/ui/CommandPalette.tsx`。浮层(Dialog、Menu、Select)共用 `ui/Popover.module.css` 的 `.surface`(`composes` 引入):不写 `border`,轮廓由主题的 `--shadow-popover` 提供(它自带 1px 描边环)。
- 侧栏顶部是线程搜索框(只过滤侧栏列表) + 项目筛选(`ProjectScopePicker`,选中的项目 id 存 `zulv.sidebar.project-scope`,纯函数在 `sidebarThreads.ts`) + 新建线程按钮(打开 `NewThreadDialog`,↵ 用项目的默认工作区模式、⌘↵ 用另一种)。列表按服务端顺序(最近更新在前)平铺。带搜索的非模态浮层用 `ui/Popover.tsx` + `ui/PickerList.tsx`;`CommandPalette` 支持 `icon`/`detail`/`onAltSelect`(⌘↵)和页脚 `hints`。
- worktree:路径/分支只由 threadId 决定(`decide.ts` 的 `worktreeFor`),第一次发消息或开终端时才惰性创建(`projects.ts` 的 `ensureThreadCwd`,进程内按路径去重并发);起点记在 `refs/ade/worktree-base/<threadId>`,整分支 diff(`getWorktreeDiff`)拿它当基准(旧数据退回 merge-base)。monorepo 子目录项目的 cwd 是 worktree 里的对应子目录(`git rev-parse --show-prefix`)。删线程走 outbox 的 `thread.cleanup`(幂等);选"保留"后由 设置 → Worktree 页的保留列表清理(`listWorktrees`/`removeWorktree` RPC,还在用的会被拒)。每个 Git 项目可在该页设默认工作区模式和创建后命令(第一次创建时在 worktree 里跑一次,失败只发时间线提示不挡 run);设置在服务端 `project_settings` 表,只有 admin 能改。
- Agent(照 Dispatch):线程的 agent 存在 `Thread.agentId`,创建时选(`thread.create` 的 `agentId`),之后可以用 `thread.setAgent` 换(事件 `thread.agentChanged`;有回合在跑也行,在跑的回合不受影响、下一回合开始前才换(`ensure` 发现会话的 agent 不对就重开);模型回到新 agent 的默认,除非同时给 `modelId`)。换了 agent,投影会删掉该线程所有 `provider_sessions`,下一回合开全新会话,并把此前的对话作为上下文随这条消息交给它(context handoff,`provider/handoff.ts` 的 `renderHandoff`/`withHandoff`,只带用户和 agent 说的话,超出预算保留最近的);任何"新开且接不回"的会话(`created && !resumed`、不是第一回合)都这样交接,时间线提示 `session.handoff`。可选列表在服务端 `apps/server/src/agents.ts`:内置预设常量(pi / claude / omp / opencode / gemini / demo)加 `agents` 表里的自定义命令(`saveAgent`/`removeAgent`/`probeAgent` RPC 都要 admin),`createAgentRegistry` 按 `id + kind + 命令` 缓存适配器。每个 agent 可在设置里开关(`agent_settings` 表,`setAgentEnabled` RPC,admin,`AgentInfo.enabled`):关掉的不出现在选择器里,`defaultId` 跳过它,`thread.create`/`thread.setAgent` 被 decide 拒绝(sink 传 `agentDisabled`),用它的线程回合失败(`run.agentDisabled`)。内置的默认只有 pi 和 demo 开着,其余要用户在设置里打开(`AgentDef.enabledByDefault`;自定义的默认开;旧库在 `db.ts` 的 `keepBuiltinAgentsInUse` 里一次性把线程或会话在用的内置 agent 记成明确开着)。状态字段照 Dispatch(`AgentInfo`):`installed`(命令在不在 PATH 里,每次现算、不 spawn)、`status`(ready/warning/error/disabled)、`auth`(authenticated/unauthenticated/unknown)、`version`、`message`、`checkedAt`(null = 还没检查过,此时只反映命令在不在)。检查结果只缓存在服务端内存里(`agents.ts` 的 `healths`,按协议加命令作废),靠适配器的 `inspect` 得出:ACP 用 `initialize` 握手拿 `agentInfo.version`,pi 用 `--version` 加 `get_available_models`(一个模型都没有就是没登录);都不开会话,所以后台可以放心跑。要确认 ACP agent 是否登录得开临时会话(`session/new` 报 -32000 就是没登录),这是 `deep` 检查,只在用户点"刷新"(`checkAgents` RPC,admin)时做,或后台发现它已经是"没登录"时升级成它(这样用户登录后不用手动刷新)。后台检查在 `agentHealth.ts`:启动时一次,之后每 5 分钟、且有客户端连着才查;原本 ready 的这次失败先不更新,30 秒后重查一次(`deferFailure`);关着的、没装的、demo 都不查;`ZULV_AGENT_HEALTH=0` 整个关掉(e2e 里要数 agent 子进程)。`startCore` 不传 `agentHealth` 就不检查,所以测试默认不碰外部命令。没有推送:网页隔 30 秒、切回页面时各拉一次 `listAgents`(只读缓存)。选择规则是 `agentChoice.ts` 的 `agentProblem`/`isPickable`(关着、没装、确认过没登录、起不来都不可选),和服务端 `defaultId` 的规则一致;服务端只在 decide 里拒绝"关着的",没装或没登录的靠会话启动时的报错。`probeAgent`("测试启动",开真的会话)和 `checkAgents` 是两回事,前者只验证能不能起会话。`provider_sessions.provider` 存的是 agent id;没有 `agentId` 的旧线程当作默认 agent,并回退到旧的适配器 id 命名空间找会话。能力(`approvals`)跟着每个 agent 走(`AgentInfo.capabilities`),界面别再读全局的。新增内置 agent = 在 `BUILTINS` 里加一行。上次选的 agent 记在 localStorage(`zulv.agent.last`,`agentChoice.ts`)。
- 模型:`Thread.modelId` 创建时可选,之后能用 `thread.setModel` 换(事件 `thread.modelChanged`;只能换成具体模型,回不到"默认"),不传就是 agent 自己的默认。对话里能选的模型和 Dispatch 一样是黑名单:`agent_models` 表里 `fetched_json` 是上次手动读取到的完整清单(默认全部显示),`hidden_json` 是隐藏的 id,`custom_json` 是手动添加的(总是显示),`favorites_json` 是收藏,`order_json` 是手动排的顺序(设置里每个模型有上移/下移按钮,只在同一组内、未筛选时可用,和相邻一项互换后整份写回 `updateAgentModels` 的 `order`;排过的在前、没排过的跟在后面,选择器按它排);`AgentInfo.models` = 清单去掉隐藏的加上手动添加的(`agentModels.ts` 的 `pickerModels`),`AgentInfo.favoriteModels` 只含其中还在的。旧库的 `selected_json`(白名单)在 `db.ts` 的 `migrateAgentModels` 里一次性转换。清单只在用户点"读取模型"时才拿(`fetchAgentModels` RPC,admin,会 spawn 进程,读不出来抛错、不动已存的东西);隐藏/手动添加走 `updateAgentModels`(admin,各自整份替换),收藏走 `setModelFavorite`(write)。适配器的 `listModels` 开一个临时会话读清单(ACP 读 `session/new` 响应里 `category: "model"` 的配置项,没有就读旧的 `models` 状态,读完 `session/delete`/`close` 掉;pi 用 `get_available_models`,id 统一成 `provider/id`)。`openSession({ model })` 和 `ProviderSession.setModel` 负责切过去(ACP 有 model 配置项就 `session/set_config_option`,否则 `session/set_model`;pi 用 `set_model`),agent 拒绝就让这次启动/这个回合失败。换模型不打断运行:`provider-turn.start` 里每个回合开始前对活着的会话调一次 `setModel`。服务端不校验模型 id、不内置模型表。
- 输入框里的 Provider + 模型选择是一个控件 `ProviderModelPicker.tsx`(照 Dispatch,纯函数在 `providerPicker.ts`):左边一列是收藏和开着的 Provider(没装的灰掉,对话正在用的即使关了也列出),右边搜索框 + 模型列表(每个 Provider 第一项是"默认模型"),搜索跨所有能用的 Provider 时隐藏左列;行尾星标收藏;打开时有能选的收藏就停在收藏页。新对话里选 agent+模型;对话里同一个 Provider 换模型发 `thread.setModel`,换 Provider 发 `thread.setAgent`(有回合在跑也能换,下一条消息起生效,选择器底部提示)。快捷键 `toggle-model-picker`(⌘⇧M)。设置 → Provider 是主从布局(`settings/AgentsPage.tsx`):左边列表带启用开关,右边状态/命令/测试启动和模型列表(星标、开关显示/隐藏、手动添加、全部显示/隐藏、按收藏/全部/隐藏分组)。开关用 `ui/Switch.tsx`,Provider 图标是 `ProviderIcon.tsx`:品牌图标是 `src/assets/providers/<key>.svg`(来自 ACP 官方 registry 的单色 `currentColor` SVG,加上 fx),用 CSS mask 画出来、颜色跟主题文字色走(个别品牌在 `providerBrand.ts` 里带自己的颜色,这是品牌数据不是主题 token);有官方彩色图标(带底色、渐变)的放 `src/assets/providers/color/<key>.svg`,优先于单色的,当背景图原样画出来、不跟主题走,所以里面不能用 `currentColor`(会变黑);`providerBrand.ts` 的 `brandKeyOf` 按 id、名字、命令的程序名(npx/uvx/node 等启动器再加上它启动的包名)整词匹配,选项和目录不看;认不出的(自定义命令、demo)退回名字首字母。以后引入新 agent = 放一个 svg + 在 `BRANDS` 里加一行。
- 用词:界面和服务端的文案里,可选的 agent 一律按语言叫 "Provider"(en)/"提供商"(zh-CN)/"供應商"(zh-TW)(设置页、选择器、提示),代码、协议、数据库里仍叫 `agent`(`agentId`、`AgentInfo`、`agents` 表),不要为了统一去改标识符。
- 添加项目的目录选择走服务端 RPC `listDirectory`(admin,只列子目录),组件在 `AddProjectDialog.tsx`(路径栏 + 子目录列表,纯函数在 `directoryInput.ts`)。文件系统归服务端,网页可能跑在别的设备上,所以不要给桌面壳加 preload / 原生文件对话框。
- 新线程是页面里的草稿,不落库:所有"新建线程"入口(侧栏、命令、新建对话框、添加项目之后)都只是导航到 `/new?project=…&worktree=…`(`NewThreadView.tsx`),发出第一条消息时才依次 `thread.create` + `message.dispatch`(同一组 commandId,重试幂等),成功后 `replace` 到 `/threads/$id`。没发消息就离开不留任何线程、worktree、scratch 目录。不要再提前创建线程。
- "无项目"线程 = 服务端托管的 scratch 项目(contracts 的 `SCRATCH_PROJECT_ID`,根目录 `~/.zulv/scratch`,不是 Git):客户端先调 `openScratchProject` 再 `thread.create`;每个线程的 cwd 是根目录下的独立子目录,由 `decide` 算出、`ensureThreadCwd` 惰性创建。显示名用 `projectLabel()` 按界面语言翻译,不要直接显示 `project.name`。
- 收纳(settled):`Thread.settledAt` 由服务端维护(`thread.settle`/`thread.unsettle` 命令,`thread.settled`/`thread.unsettled` 事件),侧栏按它分成"直接展示"和可折叠的"已收纳"区(`sidebarThreads.ts` 的 `partitionSidebarThreads`)。有运行中或排队中的 run 时拒绝收纳;新消息在 `decide` 里先自动取回。`thread.updatedAt` 只在创建时写一次,"最近活动"一律用 contracts 的 `threadActivityAt`(创建、取消收纳、最近一个 run 的开始/结束里最晚的)。自动收纳在 `apps/server/src/autoSettle.ts`:启动时和每 10 分钟扫一次,超过 `autoSettleDays` 天(服务端设置,默认 7,0 = 关闭,设置 → 对话页,`getServerSettings`/`updateServerSettings` 都要 admin)没活动、没有活着的终端的线程发 `thread.settle`(带 `ifIdleBefore`,decide 再核对一次)。取消收纳会记 `unsettledAt` 算一次活动,线程重新计时而不是永久豁免。
- 快捷键和命令面板:快捷键只在 `packages/shared/src/shortcuts.ts` 的 `SHORTCUTS` 表里登记(命令 id 即键,设置里的“快捷键”页和桌面菜单也读它;`src/commands/shortcuts.ts` 转出它并放网页侧的匹配/显示);组件用 `useCommands([...])` 注册命令(渲染着才存在,线程页卸载后命令消失),`App` 里的 `useShortcutHost()` 统一监听;有对话框打开时快捷键不穿透(命令面板自己除外)。新增快捷键别用 alt 组合。
- 路由用 TanStack Router(code-based,`src/router.tsx`),走 browser history 的 path(`/`、`/threads/$threadId`),不用 hash:`#token=`/`#pair=` 由 `runtime.ts` 读完即清。新增页面 = 在 `router.tsx` 加路由;服务端对没有扩展名的路径回退到 `index.html`(`apps/server/src/ws.ts` 的 `serveStatic`)。
- macOS 的应用名(菜单栏第一个菜单、Dock、⌘Tab、关于)取自 .app 的 Info.plist,不看 `app.setName`:开发时 `apps/desktop/scripts/start.mjs` 把 Electron.app 复制成 `apps/desktop/.electron-runtime/zulv.app`、改名换图标并 ad-hoc 签名(已 gitignore,Electron 升级后自动重建)。以后打包时要在打包配置里设 `productName`。
- 桌面应用菜单在 `apps/desktop/src/menu.ts`(`buildMenuTemplate` 纯函数,有测试):业务菜单项只带命令 id,主进程没有 preload,点了用 `webContents.executeJavaScript` 在页面派发 `MENU_COMMAND_EVENT`,由 `useShortcutHost` 按 id 执行(和快捷键同一套对话框拦截规则)。新增菜单命令 = 页面里 `useCommands` 注册该 id + 在 `menu.ts` 加一项 + 补 `MenuMessages` 三份文案;菜单上的快捷键读 `SHORTCUTS`,不要另写。
- 标题栏控件(收起侧栏、应用名、前进/后退)在 `src/Titlebar.tsx`,浮在顶部拖拽区之上:Electron 按文档顺序叠加拖拽/no-drag 区域,所以它必须渲染在所有拖拽区之后,按钮要带 `no-drag`。

# 多语言约定(apps/web、apps/desktop、apps/server)

- 支持 `zh-CN` / `zh-TW` / `en`,默认跟随系统语言(`packages/shared/src/i18n.ts` 的 `resolveLocale`,按系统偏好顺序取第一个支持的,都不支持回退 `en`)。用户可在 设置 → 语言 里固定;偏好由 `src/i18n/controller.ts` 的 `localeController` 管,存 `zulv.locale`,`system` 模式跟随 `languagechange`。
- Web 用 i18next + react-i18next:组件里 `const { t } = useTranslation()`,文案只写进 `src/i18n/locales/*.ts`。`zh-CN.ts` 是源语言,`en.ts` / `zh-TW.ts` 用 `satisfies LocaleResource`,新增 key 必须三份都补(类型检查和 `locales.test.ts` 会拦);复数写 `_one`/`_other`,每种语言都写全。`t()` 的 key 有类型检查,key 在运行时才拼出来的(服务端 key、主题错误)走 `i18n/messages.ts`。
- 模块级常量不要存展示文案:存 id/key,渲染时翻译。`SHORTCUTS` 只登记键位,显示名读 `shortcuts.<id>`;`useCommands` 的 `title`/`group` 在渲染时用 `t()` 生成。
- 不要拿界面文案当选择器或判断条件(例如 `aria-label`);需要查元素就加 `data-*`。
- 日期、时间一律走 `i18n/format.ts`(`Intl.DateTimeFormat` + 当前语言),不要直接 `toLocaleString()`。
- 服务端只发 key,不发展示文案:写进时间线或 RPC 错误的提示用 `apps/server/src/messages.ts` 的 `ref(key, params)`,同时附英文兜底 `text`(给 MCP/agent 和旧客户端);新增 `ServerMessageKey`(contracts)要同时补 `messages.ts` 和三份 `server.*` 译文。历史数据里已存的中文不迁移。
- 桌面主进程的对话框和应用菜单文案在 `apps/desktop/src/i18n.ts`(类型化字典)。启动时跟随系统语言(网页还没加载),网页加载后改用网页的 `<html lang>` 并重建菜单(`did-finish-load`、`did-navigate-in-page` 时读)。
- `<html lang>` 随语言变化(繁体字体栈靠 `:lang(zh-TW)`),首帧由 `public/theme-boot.js` 读 `zulv.locale.boot` 先设好。
