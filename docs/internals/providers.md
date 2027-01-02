# Provider(agent)

这篇管 zulv 能用的 agent 本身:预设和实例、多账号隔离、安装与升级、健康检查与登录、ACP Registry、在终端中继续。最要紧的边界:一个实例的凭据、会话和可变状态只属于它自己,凡是要起 agent 进程的地方都走同一份启动环境。界面叫 Provider、代码叫 agent,见 [i18n.md](./i18n.md);各 agent 的协议差异见 [adapters.md](./adapters.md)。

## 预设与实例

- **实例模型是一维的。** 内置预设本身是一个"默认槽"(实例 id 就是预设 id);同一预设再加一个账号、Registry 装的、本地命令,都是 `agents` 表里的一个实例。新增内置 agent 在 [`agents.ts`](../../apps/server/src/agents/agents.ts) 的 `PRESETS` 里加一行。
- **状态按实例 id 存,行为按来源认。** 会话记录(`provider_sessions.provider` 存的是实例 id)、模型清单、健康状态、环境变量按实例存;适配器选项、用量口径这类分支按来源 `base ?? id` 认,额外实例和默认槽行为一致。基于预设和 Registry 的实例只能改名,命令跟着来源走。
- **能力跟着实例走。** 界面按 `AgentInfo.capabilities` 降级,不读全局能力,不按 Provider 名字分支。
- **decide 只拒绝关着的 Provider。** 没装、没登录的不预先拦,由会话启动时报错。客户端的可选规则(`agentChoice.ts` 的 `isPickable`)要和服务端的 `defaultId` 一致。
- **demo 是测试夹具**(`apps/server/test/fake-agent.ts`),打包版里没有。默认 Provider 和任何功能都不能指望它。

## 换 Provider 与上下文交接

线程随时能换 Provider,下一回合生效。换走时各 agent 的会话记录都留着,切回来接回原会话、只补它错过的回合:原会话里有工具调用等完整上下文,比文字交接准。错过多少靠每条会话记录上的游标(会话 id 变了清零,只增不减)。接不回原会话时,把此前的对话整段交给新会话(context handoff,[`handoff.ts`](../../apps/server/src/provider/handoff.ts)):只带用户和 agent 说的话,超出预算保留最近的,压缩过的部分用最近一次压缩的摘要代替。

## 多账号隔离

同一个 Provider 的多个账号要各有凭据、会话记录和状态库:共用凭据会串号,两个进程写同一个 SQLite 会把它写坏。办法是给每个实例换配置目录([`agentProfile.ts`](../../apps/server/src/agents/agentProfile.ts)):zulv 托管的目录删实例时一起删,用户自己指定的目录绝不动。

- **共享配置只软链白名单。** 只把明确列出的偏好、技能、规则从默认目录链过去,绝不链凭据、SQLite、锁文件和会话目录。给新 Provider 写隔离规格要逐项核对它目录里哪些是凭据和状态。
- **opencode 用 XDG 分开。** `auth.json` 和 `opencode.db` 在数据目录,共享配置时只换 `XDG_DATA_HOME` / `XDG_STATE_HOME`。**Copilot** 要连 `GH_CONFIG_DIR` 一起换,账号和额度探测用 gh 的登录态。
- **Kiro 只能换 `HOME`**(kiro-cli 3.14.0、macOS 实测,2027-01):`KIRO_HOME`、`KIRO_DATA_DIR` 都分不开登录。所以账号目录是一个影子主目录([`homeMirror.ts`](../../apps/server/src/agents/homeMirror.ts)):真主目录的条目软链过去,agent 跑的命令才找得到 git、SSH 和工具配置,只有 Kiro 的配置目录和数据目录不链。删账号目录只能用不跟随软链的删法。Linux、Windows 没核对,不开。
- **macOS Keychain 跟着目录走。** Claude 按配置目录路径的哈希、Codex 按 `CODEX_HOME` 的哈希区分条目,换目录就够了。没有隔离规格的 Provider 不假装能隔离,界面直说改用环境变量。
- **启动环境只有一个出口。** `agents.ts` 的 `launchEnv` 叠加 Registry 固定值 < 隔离目录变量 < 用户的环境变量;会话、登录、健康检查、账号和额度探测、在终端中继续都从它(或 `launchSpec`)拿。新加一个起 agent 进程的地方也必须走它,否则会悄悄用上默认账号。一键升级是例外,见下文。
- **环境变量的值不下发。** `listAgents` 只给变量名,值只能经 admin 的 `getAgentEnv` 读。

## 从账号 JSON 导入(Kiro)

[`kiroAccounts.ts`](../../apps/server/src/agents/kiroAccounts.ts) 把 refreshToken 写进账号目录里 kiro-cli 自己的库,令牌交换由 kiro-cli 做,zulv 不调 Kiro 的认证接口。kiro-cli 3.14.0 实测(2027-01,只核对过社交登录):

- access token 过期就会用 refreshToken 换新,查额度(不花点数)即可触发;两次交换 refreshToken 都没换。
- 令牌里缺 `profile_arn` 时换不了,kiro-cli 直接删掉登录。
- Builder ID / 企业登录的 JSON 带 client 注册信息,存法不同,没核对,不收。

## 健康检查与后台探测

**后台探测不开会话。** 建会话可能起用户配的 MCP、跑 hook、在 agent 的会话列表里留一条(Claude 默认就会),定时检查不能有这些副作用。所以后台只握手:ACP 发 `initialize`,声明了 `auth/status` 就顺带问;pi 只问版本和模型清单,一个模型都没有就是没登录([`agentHealth.ts`](../../apps/server/src/agents/agentHealth.ts))。开临时会话的深检查只在用户点刷新、登录后确认、以及 agent 已确认没登录时做(这样用户在别处登录后能自己恢复)。读模型清单、查额度同理,见 [models.md](./models.md)、[quotas.md](./quotas.md)。测试里 `startCore` 不传 `agentHealth` 就不查,e2e 要数 agent 子进程,用 `ZULV_AGENT_HEALTH=0` 关掉。

**建得起会话不等于已登录。** 有的 agent 凭据到第一条消息才用,所以先问 `auth/status`;没有的在预设里写 `credentials`(看它自己存凭据的文件和环境变量,路径按实例的启动环境展开)或 `authProbe`(跑它自己的 CLI)。

- **Claude**(claude-agent-acp 0.113 起):没登录也建得起会话,但声明了 `auth/status`,能问到状态和邮箱。
- **Devin**:没登录也建得起会话,没有 `auth/status`,问 `devin auth status`。
- **DeepSeek Harness**:没 key 也建得起会话,`--setup` 是交互式的,只能看凭据文件和 `DEEPSEEK_API_KEY`;DSH 0.2 起文件优先于环境变量。
- **Codex、Kiro、Grok**:没登录时建会话直接被拒。**opencode、omp** 多 Provider、可免登录,没有单一账号。
- **Mistral Vibe**:账号和身份只能在会话里问(`_account/read`、`_identity/read`),它的账号探测(`agentAccount.ts`)会开一个不带 MCP 的临时会话再删掉,是"后台不开会话"的例外。

## 安装

- **zulv 装的放自己的目录,不装全局;用户装在 PATH 上的优先。** 所以用户那份可能比核对过的老(**Factory Droid** 0.233.0 没有 MCP、fork 和回合用量)。
- **内置 npm 包钉精确版本**,取发布满一周的稳定版。有的预设把它当作按版本接线的功能的最低版本(deepseek-acp 0.14.0、droid 1.42.0 的用量、原生分支、hooks 都在这个版本上核对),改之前先看预设旁的注释。
- **内置包不跑安装脚本,Registry 的包跑**:很多 Registry 包靠 postinstall 下载平台二进制。
- **装完起一次。** npm 会悄悄跳过装失败的可选依赖,而平台二进制多是可选依赖;起不来就清掉重装一次,不留坏的安装。
- **预编译包钉地址和 sha256,只认 https**([`agentInstall.ts`](../../apps/server/src/agents/agentInstall.ts)):对不上就丢,解压出的命令必须在解压目录里。
- **升级 zulv 装的那份先验证再切换:** 新版装在旧版旁边,能启动才切过去,失败只删新版。内置预编译包的新版取自 ACP Registry,只信带 sha256 的目标。
- **不能由 zulv 装的只给命令和文档链接**(预设的 `hint`)。不要给 pi、omp、opencode 加一键安装;理由没有记录,要改先问维护者。

## 一键升级

升级用户自己装的那份([`packageUpgrade.ts`](../../apps/server/src/agents/packageUpgrade.ts),各 Provider 的包在 [`providerPackages.ts`](../../apps/server/src/agents/providerPackages.ts))。**只升级能证明归属的安装:** 从 PATH 上命中的可执行文件的真实路径认出装法,用同一种方式写回同一个位置,不另装一份(否则 PATH 命中的还是旧的)。npm 全局装的用那个前缀自带的 npm,Homebrew 的用 brew,只有官方安装器装的才跑工具自己的升级命令(只有它知道自己的目录布局);认不出的、归别的工具管的(nix、Vite+、volta、bun、pnpm、yarn)不升级,有建议命令就给。预设写了 `packages` 才算核对过,没写的只显示版本。

- **不让工具自己升级 npm 安装。** 它们多半用 PATH 上第一个 npm(**Command Code** 的 `cmd update` 按 `npm prefix -g` 装,**Grok** 的 `grok update` 要求 PATH 上有 npm,pi、omp 同样),服务端的 PATH 常和用户 shell 不同,会装到别的前缀。
- **Homebrew 先于官方安装器判断**:cask 里的二进制也能自升级,但 brew 的记录会对不上。formula 自带的 `node_modules` 归 brew(pi 的 formula 就是一份 npm 包),往 keg 里装会改坏 brew。
- **同名的别的工具要挡掉。** npm 和 Homebrew 上的 `fx` 是 JSON 查看器,npm 上的 `antigravity-cli`、`kiro-cli` 是占位包。Vite+ 的 npm 垫片也不能用:它会把 `-g` 装的包另外链进自己的 bin(实测)。
- **npm 参数要压过用户的 npmrc。** 平台二进制是可选依赖,用户可能关了;npm 12 默认拦安装脚本,靠 postinstall 装二进制的包(Claude Code CLI、opencode)要显式放行。
- **Claude、Codex 的会话用适配器自带的 CLI**,除非 `CLAUDE_CODE_EXECUTABLE` / `CODEX_PATH` 指向别处;升级 PATH 上的 `claude` / `codex` 不影响会话,版本检查比的也是会话实际用的那份。
- **最新版本问同一条线。** 官方安装器那条线和 npm 的 latest 常不同步;opencode 1.x 和 2.x 是不同的 npm 包;Grok 有 unified 2.x、stock 1.x 两条线和 alpha 渠道,只能问它自己(`grok update --check --json`)。Hermes 没有可靠来源,不比。
- **退出码 0 不等于升级了。** 已是最新、后台自动更新拿着锁(Devin 说 "Another update is already in progress; skipping.")、Tern 管的 omp、关了自动更新的 droid、npm 镜像的最短发布时间,都是退出码 0;所以跑完重读版本,没往前走就算失败。omp、Kiro、Devin、fx 还会在后台自己更新。
- **超时要留足。** 几百 MB 的二进制实测慢网下要十几到二十几分钟;npm 中途被杀会留下半装的包(入口已删),要重跑一次。
- **升级的是整台电脑上的那份**:用服务端的环境,不带实例的环境变量;成功后用这份安装的 Provider 都重新握手。

各官方安装器的自升级都在 2026-12 用隔离的 HOME 装旧版真跑过(macOS arm64),按代码里的参数跑都不问确认、不改 rc 文件、不多入口。容易做错的:

- **Codex**(0.178.0 → 0.180.0,2026-12 实测):`codex update` 是重跑官方安装脚本,必须带 `CODEX_HOME`、`CODEX_INSTALL_DIR` 和 `CODEX_NON_INTERACTIVE=1`,否则会在 `~/.local/bin` 多放一个入口、往 `~/.zprofile` 加 PATH。
- **pi**(2026-12 实测):`pi update --self` 要经过启动脚本(它设的 `PI_MANAGED_INSTALL_ROOT` 才让 pi 认出托管安装),用 PATH 上的 npm,要 Node ≥ 22.19。
- **omp**(2026-12 实测):`omp update` 升级 PATH 上第一个 `omp`,不是被执行的那个,所以入口目录要放 PATH 最前。
- **opencode**(2026-12 实测):只认 curl 装到 `$HOME/.opencode/bin/opencode` 的;不能带 `--method curl`(会另装一份);只开 2.x,1.x 的升级会改 `~/.zshrc`、会卡在确认上。
- **Antigravity**(2026-12 实测):官方安装器装出的是 `~/.local/bin/agy`,预设启动的是 `antigravity`,只装了 `agy` 的用户找不到命令。
- **Kiro**(2026-12 实测):`kiro-cli update` 不问确认;会问的是安装器,别重跑安装器。
- **fx**(2026-12 实测):`fx upgrade` 不能带 `--channel`,那会改写用户的渠道设置。
- **Devin**(2026-12 实测):要带 `--process-model in-process`,否则会起后台 daemon。
- **Hermes**:`hermes update` 会重装依赖、重启它的 gateway,只给建议命令。**Factory Droid** 自带的自动更新会换掉正在用的程序,只建议 `droid update`。
- **Mistral Vibe**:本机没装,没核对过,核对前别写 `packages`。

改一个 Provider 的 `packages` 之前,用 [`upgrade-probe.ts`](../../apps/server/scripts/upgrade-probe.ts)(用法见文件开头)在隔离目录里跑一次,看版本前进没有、有没有多出入口、改没改 shell 配置。在沙箱 HOME 里用官方安装器装旧版:

- **fx**:`bash setup.sh v<版本>`(`fx.sh/setup.sh`)。
- **opencode**:`bash install.sh --version <版本> --no-modify-path`(`opencode.ai/v2/install`)。
- **Devin**:分版本的 `static.devin.ai/cli/<版本>/setup.sh`;最后一步 `devin setup` 没登录会退出 1,但文件已经装好。
- **omp**:`sh install.sh --binary --ref v<版本>`(`omp.sh/install`)。
- **Grok**:先用 `x.ai/cli/unified/install.sh` 装最新版(版本是它的第一个参数),再 `grok update --version <旧版>`。
- **Kiro**:`bash install.sh --version <版本>`(`cli.kiro.dev/install`)。
- **pi**、**Antigravity**:安装器不能选版本,照它的步骤手工摆。pi 是把 `pi.dev/api/installer/releases/<版本>/` 的 `package.json`、`package-lock.json` 放进 `install/staging` 跑 `npm ci`,挪进 `releases/<版本>`,再写 `current-version`;Antigravity 是把官方 release 压缩包里的 `antigravity` 复制成 `~/.local/bin/agy`。

## ACP Registry

[`acpRegistry.ts`](../../apps/server/src/agents/acpRegistry.ts) 读官方的 `registry.json`,拉不到时用上次存下的。

- **只装能钉住版本的。** npx 分发要写了精确版本,预编译包要能解压;装不了的(uvx 等)照样列出、标成暂不支持,以后一个个适配。
- **"已验证"只收亲手加进来过的**(`agents.ts` 的 `VERIFIED_REGISTRY_IDS`):官方索引里很多包实际装不起来。
- **预编译包没写 sha256 的也收**(不少条目没有):只靠 https,装时算出 sha256 记下,界面注明无法校验。内置预设经 Registry 升级时仍只信带 sha256 的。
- **加实例时存快照**(实例的 `install_json`),启动不依赖网络。同一条目能加多份实例,共用一份安装,删掉最后一个实例时一起删。
- **Registry 实例只用 zulv 装的那份。** 预编译类可以选用 PATH 上的同名程序,选了先按 Registry 的启动参数握手,确认它真说 ACP;之后它从 PATH 上没了就算没装,不悄悄下载。npx 类包名和命令名对不上,不做。
- **内置预设自己的条目不出现在搜索里**(预设的 `registryIds`);要第二份,从预设加实例。

## 应用内登录

[`agentAuth.ts`](../../apps/server/src/agents/agentAuth.ts) 按 agent 在 `initialize` 里声明的 `authMethods` 登录。客户端除了 `auth.terminal`、`elicitation.url`,还声明 `_meta["terminal-auth"]`,兼容靠 `_meta` 暴露终端登录的 agent(Mistral Vibe)。

- **agent 要打开的链接,用户点了才算同意。** 终端登录在服务端的 pty 里用实例的启动环境跑。
- **结束后都要确认:** 开一个临时会话,再 deep 刷新,刷新完才报成功。对没登录也建得起会话的 agent,临时会话证明不了什么,状态以 deep 刷新为准。
- **登出只在 agent 声明了 `auth.logout` 时提供;** 登录状态是 unknown(含检查出错)时照样给登录按钮。
- **进度不走推送,界面轮询。** 这些 RPC 都是 admin:会起 Provider 进程、开 pty。
- **真正的报错常在 `error.data` 里。** 很多 agent 回 -32603 时 message 只有 "Internal error",没登录也常这样说;ACP 连接层把 `error.data` 接在报错后面,判断没登录要连文字一起匹配。
- **登录链接可能只在 stderr 里。** 有的 agent 自己开浏览器失败时只把链接打在 stderr 上,所以要读 stderr 把链接交给用户。

## 在终端中继续

把对话交给 agent 自己的终端界面(TUI):关掉 zulv 这边的会话,开一个终端填好接回命令(不带回车),入口在 [`terminalResume.ts`](../../apps/server/src/provider/terminalResume.ts)。有进行中或排队的回合、还没有会话、或有待做的原生分支(记着的会话不是对话现在的样子,见 [branching.md](./branching.md))时拒绝。

- **Kiro**(kiro-cli 3.14.0 实测):会话有租约。zulv 的进程活着时 CLI 报 `SessionHeldElsewhereError`,关掉后能接回。TUI 占着时 zulv 能 `session/load`,但发消息报同样的错,回合失败,不会换成新会话;TUI 退出后恢复,agent 记得 TUI 里的回合。
- **Factory Droid**(droid 1.42.0 实测):没有租约,zulv 的会话开着时 TUI 也接得上,两边都能写,所以 zulv 一样先关会话。TUI 要求工作目录(或上级)已被信任。
- **TUI 里的回合**不进时间线,也不算进用量:droid 的用量按会话记录做差,接回时的基线已经含它们,见 [usage.md](./usage.md)。
- **接入别的 agent 前**,先实测接回命令和会话占用:zulv 开着时终端能不能接、终端开着时 zulv 能不能发、两边会不会同时写。droid 的测法见 [`droid-probe.ts`](../../apps/server/scripts/droid-probe.ts) 的 resume 场景。
