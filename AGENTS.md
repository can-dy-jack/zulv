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

# zulv

zulv 是 coding agent 的控制面。Node 服务端拥有 agent 进程、终端、git、项目文件和数据库;网页和桌面版(Electron 壳,自带一个服务端)经带令牌的 WebSocket RPC 控制它。agent 经 ACP 或 pi 的 RPC 接入,也能经 zulv 的 MCP 反过来调用 zulv。

这份文件只放原则和索引。改某块代码之前,先读下面索引表里对应的文档。

## 原则

### 边界

- **执行在服务端那台电脑上。** 网页可能开在另一台设备上:文件、进程、编辑器、终端都在服务端执行,客户端只传 id 或相对路径,由服务端解析并校验在工作目录里。别在客户端或桌面壳里做本地文件操作;桌面主窗口没有 preload。系统级的事(比如防睡眠)放服务端,命令行起的服务端也要管。见 [architecture.md](docs/internals/architecture.md)。
- **Provider 的差异封在适配器后面。** 编排和界面只看 `capabilities`,不按 Provider 名字分支;按 agent 开哪些适配器选项,只在 Provider 注册表([`agents.ts`](apps/server/src/agents/agents.ts))里按来源定。起 agent 进程一律经注册表给的启动环境,否则多账号隔离失效。见 [providers.md](docs/internals/providers.md)。
- **决策里不做 I/O,副作用在提交后执行。** 事件、投影、回执、outbox 在同一个事务里写。新增副作用类型要归进 `outbox.ts` 的两类之一,否则崩溃重启后会卡住整个线程。
- **契约也用来解码库里的旧数据。** `packages/contracts` 的新字段要可选或有默认值,已有字段不能收紧。表结构只做加法,打开库时幂等补齐。

### 外部 agent

- **先实测,再开。** 用量口径、原生分支、上下文构成、插件 hooks、终端接回这类按 agent 的接线,只给实测核对过的 agent 打开。结论写进对应文档,带版本和日期。没核对的不开,别猜。实测脚本在 `apps/server/scripts/*-probe.ts`,跑真回合、花真额度,只在需要时跑。见 [testing.md](docs/internals/testing.md)。
- **后台探测没有副作用。** 健康检查、额度、模型目录这类自动跑的探测不调模型、不花额度、不跑用户的 hook 和 MCP、不留会话记录、不改或续期 agent 的凭据。做不到的只能由用户手动触发。
- **不写用户自己的 agent 配置和项目文件。** 要给 agent 塞东西,用 zulv 生成的文件,经环境变量、启动参数或 ACP `_meta` 传。
- **数字以 agent 报的为准。** zulv 测的只补 agent 没给的;估算要标成估算;拿不到的整行不显示,不画 0。价格和模型能力只来自模型库(models.dev + LiteLLM),不手工维护。

### 安全

- **子进程数组传参,不经 shell。** 密钥走环境变量,不走命令行参数(`ps` 看得见)。新的 git 调用一律走 `workspace/git.ts`,见 [git.md](docs/internals/git.md)。服务端、桌面壳、脚本起子进程都带 `windowsHide: true`,外部 CLI 经 `launchSpec`(`windowsHide.test.ts` 会拦)。
- **RPC 权限按它最坏能做到什么来定。** `ws.ts` 的 `REQUIRED_SCOPE` 里四种:read / write / terminal / admin。能让 agent 或服务端的凭据做事、读到对话之外的文件内容的,至少 write。拿不准就往高给。
- **新增存密钥、或和这台机器绑定的表或列,要同步备份的 `scrub`**(恢复时要保留本机那份的,同步 `carryCredentials`)。
- **日志只写本地,不写令牌、凭据和用户消息正文。** 用 `console.error` / `console.warn`,别另起 logger。
- **Git 不替用户做不可逆或要判断的事。** 拉取只快进,从不强推,冲突不替用户合并;丢弃前先拍快照;不删不是本线程建的分支。

### 在 zulv 里开发 zulv

很多改动是在 zulv 里跑的 agent 做的。只属于服务端自己的环境变量(数据目录、端口、渠道等)要加进服务端 `main.ts` 的 `SELF_ENV`,启动时读掉并从 `process.env` 删除;否则在 zulv 的终端里再起一个 zulv,它会拿到宿主的数据目录和端口,两个服务端写同一个 SQLite。

### 代码组织

- 按功能分组,新文件放进最贴近的组,别堆在 `src` 根上。测试和被测文件放同一目录。
- **同一目录下的文件名不能只差大小写**(比如纯逻辑 `gitRows.ts` 对组件 `GitPanel.tsx`,别起名 `gitPanel.ts`):macOS 不区分大小写,`.module.css` 的类型会找不到。
- 长对话的客户端只有最近一段条目,页面只挂着一段回合。"看整个对话"的功能要自己处理没加载的部分。见 [thread-view.md](docs/internals/thread-view.md)。

### Web 界面

细节和理由见 [web-ui.md](docs/internals/web-ui.md)。

- 颜色、圆角只用语义 token(`var(--bg-panel)`),不写 hex;新增 token 要让每个内置主题都有值。
- 字号只用角色 token,CSS 里不写 `font-size` / `line-height` 的 px 值(`theme/fontScale.test.ts` 会拦)。
- 新组件用 CSS Modules。业务代码不直接 import `radix-ui`、`motion`、`echarts`,用 `src/ui/` 的封装;按钮只用 `ui/Button.tsx`;ECharts 只在懒加载边界内引用。
- 快捷键只在 `packages/shared/src/shortcuts.ts` 的 `SHORTCUTS` 登记,不用 alt 组合。路由用 TanStack Router 的 path,不用 hash。CSP 不允许内联脚本。
- 新增的独立面板或大块对话框内容,自己包一层 `ErrorBoundary` + `PanelCrash`。

### 多语言

细节见 [i18n.md](docs/internals/i18n.md)。

- 文案只写进 `zh-CN` / `zh-TW` / `en` 三份语言包,三份一起补。模块级常量存 id / key,渲染时翻译。不拿界面文案当选择器或判断条件。
- 服务端只发 key(`messages.ts` 的 `ref`),附英文兜底。
- 日期时间一律走 `i18n/format.ts`。中文文案用全角标点。
- 界面里叫 Provider(提供商 / 供應商),代码、协议、数据库里叫 agent,不为了统一去改标识符。

## 按区域先读

改某块代码之前先读对应的文档。

| 区域                                                                                   | 先读                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 整体分层、编排主线、RPC 权限、数据目录与表结构、存储与备份、防睡眠、日志               | [architecture.md](docs/internals/architecture.md) |
| 测试、假 agent、回放、实测 probe                                                       | [testing.md](docs/internals/testing.md)           |
| Provider 预设与实例、多账号隔离、安装与一键升级、ACP Registry、登录、在终端中继续      | [providers.md](docs/internals/providers.md)       |
| ACP / pi 适配器里各 agent 的协议差异                                                   | [adapters.md](docs/internals/adapters.md)         |
| 回合:插话、审批与权限模式、提问、计划模式、自发回合、上限与重试                        | [turns.md](docs/internals/turns.md)               |
| 回退、重新生成、分支、原生分支                                                         | [branching.md](docs/internals/branching.md)       |
| 上下文占用、压缩、上下文大小与构成                                                     | [context.md](docs/internals/context.md)           |
| 模型库、模型目录、换模型、思考强度、速度档、Ultracode                                  | [models.md](docs/internals/models.md)             |
| 用量与费用统计、点数(credits)、对话里的 token / 费用 / 用时                            | [usage.md](docs/internals/usage.md)               |
| 剩余额度探测                                                                           | [quotas.md](docs/internals/quotas.md)             |
| 插件:安装、MCP / 技能 / hooks 的投递                                                   | [plugins.md](docs/internals/plugins.md)           |
| git 调用约定、源代码管理、同步与 PR、diff、冲突                                        | [git.md](docs/internals/git.md)                   |
| worktree、基准分支、环境准备、清理、并行方案                                           | [worktree.md](docs/internals/worktree.md)         |
| 项目、无项目线程、新线程草稿、标题、收纳、侧栏、导出                                   | [threads.md](docs/internals/threads.md)           |
| 对话页:时间线、长对话分页、目录、详情卡片、查找、代码块、画廊                          | [thread-view.md](docs/internals/thread-view.md)   |
| 输入框:`/` 命令、`@` 引用、召回、附件                                                  | [composer.md](docs/internals/composer.md)         |
| 右侧面板:文件、文件树、HTML 预览、终端、在编辑器中打开                                 | [panels.md](docs/internals/panels.md)             |
| Web 外观与交互原语:主题、字号、组件、toast、报错兜底、分栏、设置页、快捷键、路由、图表 | [web-ui.md](docs/internals/web-ui.md)             |
| 多语言                                                                                 | [i18n.md](docs/internals/i18n.md)                 |
| 桌面版:标题栏、打包、Windows、渠道、菜单、窗口、系统通知                               | [desktop.md](docs/internals/desktop.md)           |
| 内置浏览器                                                                             | [browser.md](docs/internals/browser.md)           |

插件的设计稿和逐 agent 计划在 [`plan/plugins/`](plan/plugins/)。

## 验证

- 提交前跑 `vp check`(格式、lint、类型)和 `vp test`;各包的 `tsc` 是 `vp run typecheck`。迭代时在包目录里 `vp test run <文件>`。
- 网页的组件测试在 Node 里跑,没有 DOM。交互和样式改动要在真的页面里看一遍(`vp run dev`)。
- 不要为了验证去跑 `*-probe.ts`(花真额度),除非用户要求。

## 文档

大部分代码改动不需要改文档。agent 能读代码。

- **`docs/internals/` 只写四类东西:** 架构上的决定和理由;跨组件的约束;从源码里不容易发现的坑;外部 agent、协议、第三方库的实测结论(带版本和日期)。加一段之前先问:不写这段,维护者会做错什么?读相关代码就能回答的,不写。
- **不逐个介绍功能,不列字段、方法、常量、超时、上限、默认值、迁移号,不复述控制流,不维护文件清单,不追加 PR 总结或进度。** 会漂移的东西一定会漂移;类型、测试和代码已经记录了实现。
- **只关乎一处代码的理由写成那处代码旁的简短注释。** 跨边界、或需要代码承载不了的背景时才写进 internals。链接到源码,不要抄源码。
- **决定或约束变了,就改写或删掉原来那段,不要再追加一段新说法。** 新开一篇要有独立、长期存在的理由,并在上面的索引表加一行。
- **这份 AGENTS.md 只放原则和索引。** 新功能的说明不写进这里,写进对应区域的文档。它会被注入每个 agent 的上下文,超过上限会被截断。
- 文档用中文,标点沿用仓库文档的写法(逗号、冒号、括号半角,句末"。")。设计稿和逐步计划放 `plan/`,不放 internals。
