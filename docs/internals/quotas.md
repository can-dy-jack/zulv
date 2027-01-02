# 额度探测

额度探测读各 Provider 账号还剩多少额度(订阅的滚动窗口、余额),和 zulv 自己记下的用量([usage.md](./usage.md))是两回事。探测是只读的旁路,打开额度弹窗就会自动跑,所以它不能花额度,也不能改动账号、agent 或用户机器上的任何状态。入口是 [`probe.ts`](../../packages/usage/src/server/probe.ts) 的 `QuotaProbe` 和服务端的注册表 [`agentQuotas.ts`](../../apps/server/src/agents/agentQuotas.ts)。

## 探测不能有副作用

- **不调模型、不花额度。** 只用 agent 的本地命令或只读接口。看起来最直接的办法常常要花钱:无头模式下的 `junie "/usage"` 会被当成普通任务发给模型。
- **不留会话记录。** 能不开会话就不开:Grok 的扩展方法在 `initialize` 之后就能问,开会话会在 Grok 那边留一条记录。非开不可的,让它不落盘(Claude)或用完就删(Junie、Mistral Vibe)。老版本 kiro-cli 没有扩展方法,只能退回文本的 `/usage`,会留一条空会话,所以只在新方法不存在时才走那条路。
- **不跑用户的 hook、MCP 和设置。** Claude 的 `quota/status` 要借一个活着的会话,所以开会话时让它不读用户设置:不跑 hook、不起用户的 MCP、不存会话记录。探测进程在系统临时目录里起,不碰用户的项目。必须启动完整程序(会加载插件和 MCP)的探测只能由用户手动触发,见下一节。
- **能让 agent 自己答,就不碰凭据。** 优先用 agent 自己的子命令、ACP 扩展方法或它自己连的后台服务,它们用 agent 缓存的登录回答。agent 什么接口都不给时,才去读它存在本机的 key 或令牌,而且只读不写。
- **会轮换 refresh token 的令牌不替 agent 续期。** 我们一续,agent 手里那份就作废,用户会被登出;续期要改 agent 自己凭据文件的,同样不碰。Factory 和 Cline 都因此绕开了它们的登录令牌(见下面各自的条目)。
- **终端界面里不按回车。** TUI 启动时弹窗的默认项常有副作用:Factory 的目录信任一回车就写进用户设置,"安装 VSCode 扩展"默认是安装。关弹窗只用 Esc,回车只用来提交那一条斜杠命令,而且要先看到就绪标志;没看到就宁可超时。
- **探测期间关掉 agent 的自动更新。** 能关就关(环境变量或启动参数),不然它可能借这次启动换掉用户正在用的程序。
- **会改账号状态的操作和探测分开。** 每日签到领点数这类操作不放进 `probe`,单独一个要 write 权限的 RPC(`claimAgentCheckin`),只在用户点了才做;`getAgentQuotas` 是 read 权限。

## 重探测只能手动触发

有的 Provider 没有任何程序化的额度接口,只能在伪终端里起它的完整 TUI、输入斜杠命令、读屏幕上画出的面板。这类探测标成"重"的(`QuotaProbe.heavy`),因为一次要十几秒;会加载用户的插件、技能和 MCP 服务,这是轻量探测绝不做的事,只在用户明确要求时才接受;屏幕文案一改版就解析不出来,这时报"不支持",不猜。

所以自动查的入口(打开额度弹窗、桌面版托盘)只跑轻量探测,重探测只有按 agent 点名才跑,结果也留得更久。界面把它们单独列出、写明这次查询会做什么,用户点了才查。[`agentQuotas.test.ts`](../../apps/server/src/agents/agentQuotas.test.ts) 守着"不点名不跑"。

读屏的坑:原始输出流里旧的文字不会被擦掉,不能靠某段文字消失来判断就绪,要等就绪标志出现并且输出安静下来;按 Esc 关掉一个弹窗后,只在之后的新输出里找下一个,否则旧弹窗的残影会被再认一次。伪终端由服务端注入(node-pty),`@zulv/usage` 不依赖原生模块。

## 各 Provider 的取数方式

每个[探测文件](../../packages/usage/src/server/providers/)开头的注释写着它怎么取数;这里记的是为什么这样取,以及对方的怪癖。

- **Claude**(claude-agent-acp 0.118.1,2026-12 实测):ACP 的 `quota/status`,0.118 起在 `initialize` 里声明 `agentCapabilities.quota`。数据和 `/usage` 是同一份,不调模型。适配器要借活着的会话来读,所以要开会话。套餐和邮箱取 `auth/status`;API key 登录没有订阅窗口,报不支持;没声明 `quota` 的老适配器也报不支持,而且不开会话;`session/new` 被拒(-32000)是没登录。实测用的是 API key 登录,隔离设置与否结果一样;订阅账号各个额度池的形状只按适配器源码(`quota-status.ts`)核对过。
- **Antigravity**(`antigravity` / `agy` 1.5.x 起):`antigravity usage --json`,不开会话、不碰凭据文件,给 Gemini 和 Claude/GPT 两组各自的 5 小时和每周额度。旧的 `agy-acp-server` 没有这个子命令,报不支持。
- **Grok**:`grok usage` 要连后台服务,常常不可用,所以起 `grok agent stdio`,在 `initialize` 之后直接问 ACP 扩展方法,用 Grok 缓存的登录回答。2.0(2.0.25 实测)是 `_x.ai/account/usage`,1.x 是 `_x.ai/billing`,两者形状不同;先问新的,没有这个方法(-32601)再问旧的;回 -32000 是没登录。1.x 的预付额度单位不明,不显示。
- **Devin**:没有程序化接口(没有 `devin usage`,ACP 里没有 `/usage`,print 模式不认),只能读 TUI 里 `/usage` 的面板和底部状态栏,是重探测。没登录时 TUI 会停在登录界面白等,所以先问一句 `devin auth status`。
- **Factory**(droid):没有程序化的用量命令。后端的 `/api/billing/limits` 要登录令牌,而令牌在 droid 自己加密的凭据库里(密钥在系统钥匙串),几小时就过期,续期还会轮换 refresh token,所以不碰,改在 TUI 里输入 `/limits` 读面板(重探测)。目录信任弹窗的回车会把目录写进用户 `~/.factory/settings.json` 的 `trustedFolders`,`--settings`、`FACTORY_HOME_OVERRIDE` 都绕不过,子目录还会继承已信任的目录,所以探测固定在临时目录下的一个空目录里跑,遇到信任弹窗就退出,提示用户在那个目录里信任一次。未登录时 droid 会拉起浏览器,所以起 TUI 前先用 `droid doctor --auth --json` 查登录态。面板上的重置时间只写到"N days"或"Xh Ymin",天数向下取整,所以重置时间是估算。
- **Junie**:没有独立的用量命令,无头发 `/usage` 会白烧 credits。ACP 会话里的 `/usage` 是本地命令,回合立刻结束、token 全 0,回复是 Markdown;本地安装不带 `--acp` 会起 TUI。回复正文是 `agent_message_chunk` 通知,在 `session/prompt` 的响应之前到;邮箱在 `_auth/status_update` 里。问完 `session/delete`,不在 `~/.junie/sessions` 留记录。建不了会话(-32000)是没登录。
- **omp**(19.9.0,2027-01 实测命令与未登录输出;订阅账号的窗口形状只按 omp 源码 `usage/stencil.ts` 核对过):只报 omp pass(provider id `stencil`),`omp usage --json --provider stencil --no-extensions` 用 omp 自己存的登录回答,不调模型。omp 会把不认识的子命令当提示词发给模型,所以先查版本,低于 19.8.0 不执行 `usage`。预付 credits 的余额不在它的报告里,不显示。
- **pi 里的 Radius**(pi 1.12.0、Radius API 1.0.0,2027-01 按 pi 源码和网关的 OpenAPI 文档核对,没有用订阅账号实测):网关有公开的只读账单接口,用 pi 存的凭据请求。OAuth 令牌过期时不续:`pi auth print-bearer-token` 会续期并改写 `auth.json`,后台探测不能用。pi 是多 Provider 的,没配 Radius 时这个探测不匹配,额度里不出现 pi。组织余额只在这个人能用到时显示(没有会员,或开了用完后按量付费)。会员附赠额度是否计入接口的 `allowance` 还没确认。
- **opencode**(2.x):`opencode api experimental.usage.limits`,由 opencode 替我们连它的后台服务(必要时拉起)、用它存的登录回答,我们不碰密钥。没登录 Console 工作区时接口的 `data` 是 null。1.x 没有 `api` 子命令,报不支持。
- **Copilot**:CLI 没有额度子命令(`/usage` 只在交互界面里显示),ACP 也没有额度方法,所以走 Copilot 自己用的只读内部接口 `GET /copilot_internal/user`,借服务端那台机器上 `gh` 的登录态(也认 `GH_TOKEN` / `GITHUB_TOKEN`),不开会话、不读密钥文件。`quota_reset_at` 常是 0,重置时间要读 `quota_reset_date`。`gh` 没装是错误,没登录是未登录,接口 404 是这个账号没有 Copilot。
- **Mistral Vibe**(vibe-acp):`initialize` 后先问 `_auth/status`,没登录就结束、不开会话;登录了才开临时会话问 `_account/read` 和 `_identity/read`,用完 `session/delete`。没有 `_auth/status` 的老版本跳过这一步;没有 `_account/read`(-32601)报不支持。
- **DeepSeek Harness**:额度就是 DeepSeek 平台账号的余额,没有窗口和重置时间;官方只给只读的 `GET /user/balance`,按 API key 取。key 从它自己存的地方读:先看 `deepseek-acp --setup` 写的凭据文件(DSH 0.2 起凭据文件压过环境变量),再看 `DEEPSEEK_API_KEY`。没有 key(提示用户跑 `deepseek-acp --setup`)或 key 被拒都算未登录。
- **Cline**:哪里都没有额度接口:CLI 没有 usage / balance 子命令,ACP 侧 `account/read`、`_cline/usage` 之类一律 -32601,回合里也不发 `usage_update`。数字只有它的账号接口 `api.cline.bot` 给,认 dashboard 上建的 API key,也认 OAuth 令牌;OAuth 令牌只有 60 分钟寿命,续期得改 cline 自己的 `providers.json`,所以只用前者,由用户填在 Provider 实例的环境变量 `CLINE_API_KEY` 里;没有 key 或 key 被拒都算未登录。按量付费账号问套餐接口得到 404 `no plan history found for user`,意思是没有订阅,不是错误。余额单位是微美元。

## 新增探测

- **快照的类型有两份。** `@zulv/usage` 不依赖 contracts,快照、窗口 id 这些类型在 [`contracts/src/rpc.ts`](../../packages/contracts/src/rpc.ts) 和 [`usage/src/types.ts`](../../packages/usage/src/types.ts) 各写一份,改字段两边一起改。
- **窗口要有名字。** 界面按窗口的 `id` 取文案,或者用探测给的 `label`;只按时长写的"5 小时""7 天"是最后的兜底,分不清同一个 Provider 里时长相同的几组(Antigravity 的 Gemini 和 Claude/GPT 各有一组 5 小时和每周)。新 id 要在每种语言里加 `usagePage.window.*` 文案,重探测还要加取数方式的说明 `usagePage.heavy.method.*`。
- **用实例的启动环境。** 探测拿到的是 Provider 实例的命令和环境变量,同一个 agent 的几个账号靠它隔开(见 [providers.md](./providers.md));读配置和凭据的路径要看实例的环境变量,不能只看服务端进程自己的。
- **起进程照桌面版的规矩。** 外部命令过 `launchSpec` / `execCommand`,结束时连子孙进程一起结束:Windows 上经 cmd.exe 起的、不会自己退出的程序(比如 codex 的 app-server),只结束外壳的话每查一次就留下一个。见 [desktop.md](./desktop.md)。
