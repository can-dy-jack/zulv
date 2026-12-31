# 插件

这篇管 Agent Plugins(1.0.0 / 1.1.0)格式插件的安装、存放,以及 MCP、技能、hooks 怎么交给各个 agent。最要紧的边界:agent 拿不到原始插件目录。zulv 读插件、执行 hook,再按每个 agent 能接受的方式生成投递物,不写用户自己的 agent 配置目录和项目文件。设计稿是 [design.md](../../plan/plugins/design.md),逐 agent 的计划、调研和实测记录在 [agents.md](../../plan/plugins/agents.md),这里不重复。入口:服务端 [`plugins/index.ts`](../../apps/server/src/plugins/index.ts),纯逻辑 [`@zulv/plugins`](../../packages/plugins/src/index.ts),按 agent 投递在 [`deliver.ts`](../../apps/server/src/plugins/deliver.ts)。

## 为什么由 zulv 生成投递物

- **不把插件目录直接交给 agent 的原生加载器。** 多数 agent 的原生加载器只认 1.0.0,有的见到 1.1.0 会整个拒绝(design.md §2)。hook 统一由 zulv 执行,`PLUGIN_DATA`、超时、结果合并、运行记录只实现一遍,每个 (agent, 事件) 也只有一个执行者,不会重复跑。
- **SessionStart / UserPromptSubmit / Stop 由服务端执行,对所有 agent 一样。** 代价见 design.md §2.1:上下文是用户消息的一部分(接在消息后面,斜杠命令仍在最前);Stop 续轮是新的 run。PreToolUse / PostToolUse 只能在 agent 进程里拦,所以经桥接。
- **启用改动从下次开 agent 会话起生效。** 投递物在开会话时生成,正在跑的会话不改。
- **只跑装过的插件。** 不自动发现仓库里的插件目录,打开别人的项目不该执行代码。
- **校验按规范的失败粒度。** 清单错整个拒绝,某个组件文件错只停用这一类组件,单项错跳过那一项。别为了省事把局部错误升级成整个拒绝。

## 安装与副本

- **装的就是预览看到的那份。** 预览时就把来源复制成副本并列出会执行的命令和会连接的地址,安装只认预览的 id、把这份副本挪进存放区,不重新拉来源。否则确认之后来源变了(Git 分支前进、npm 标签移动、本地目录被改),装进来的就不是用户审过的东西。同名再装是更新,命令或地址变了要提示。
- **来源固定到不可变的版本,且拉取本身不能执行代码。** Git 固定到提交号,npm 固定到解析出的 `包名@版本`。Git 拒绝 `ext::` 这类会执行命令的远程助手和 `-` 开头的地址、ref;npm 只认版本 / 范围 / 标签写法,`npm pack --ignore-scripts`、不装依赖。
- **副本自包含、只读。** 不要根上的 `.git`,符号链接解开成内容,指到插件外的拒绝([`files.ts`](../../apps/server/src/plugins/files.ts))。之后只读这份,用户改原目录不影响已装的插件。
- **开会话前核对副本,被改了就停用。** 对不上内容哈希标成 `tampered`、副本不见了标成 `missing`,都停用并提示,重新安装才恢复。这只防意外修改:agent 有 shell 时和用户是同一权限,别把它说成防篡改的安全边界。
- **手动添加的 MCP 服务存成一个只有 `mcp.json` 的本地插件。** 这样只有一条投递路径,手动服务不要另写一套。
- **所有插件 RPC 都是 admin。** 装插件等于在服务端那台电脑上装软件。hook 和 MCP 进程以服务端用户的身份运行,不受 agent 沙箱限制(design.md §4)。

## MCP 投递

- **stdio 服务一律经 zulv 写出的启动脚本起**([`launcher.ts`](../../apps/server/src/plugins/launcher.ts))。ACP 的 stdio 只有 command / args / env,没有工作目录,而规范要求默认在插件根目录里跑、设 `PLUGIN_ROOT` / `PLUGIN_DATA`。交给 agent 的命令是 Node 加这个脚本,真正的命令、cwd 和插件写的环境变量编码在参数里。
- **插件写的环境变量放参数、不放 env。** pi 和 omp 会对 env 的值做插值(`$VAR`、`${VAR}`,开头的 `!` 当命令执行),base64url 的参数里没有这些字符。
- **用户补的密钥走 env,不走参数。** 参数在 `ps` 里别的用户看得见。启动脚本只记变量名,值从 agent 传进来的环境取,优先于插件写的。pi 的扩展把这些值转义成字面值([`mcpExtension.ts`](../../packages/provider-pi/src/server/mcpExtension.ts) 的 `escapePiValue`,照 pi 1.12 的 `resolve-config-value.js` 核对过);omp 走 ACP,用户补的值目前没有转义。
- **桌面版的 Node 是 Electron。** 启动脚本和 hook 桥接都用服务端自己的 `execPath`,桌面版要加 `ELECTRON_RUN_AS_NODE=1`。
- **按 agent 声明的传输方式过滤。** stdio 是 ACP 基线,HTTP / SSE 要 agent 在 `initialize` 里声明过才传([`acpMcp.ts`](../../packages/provider-acp/src/server/acpMcp.ts))。Codex、opencode 2、DeepSeek 收到 SSE 会让整个 `session/new` 失败(源码核对),即使声明了也不传;opencode 1.x 本来能用,按 opencode 一起关。
- **插件出错不挡开会话。** 准备插件 MCP 或投递物失败只 warn,会话照常开。

## 技能

agent 有原生技能加载方式就用原生的,没有就由 zulv MCP 的 `skill` 工具代替([`skillTool.ts`](../../apps/server/src/plugins/skillTool.ts))。走原生的 agent 不再给 `skill` 工具,免得一份技能出现两次(`deliver.ts` 的 `nativeSkills`)。设置页 [`PluginsPage.tsx`](../../apps/web/src/settings/PluginsPage.tsx) 里"哪些 Provider 原生加载技能、哪些接了工具 hooks"是手写的列表,接一个 agent 要同步改。

## hooks 的失败语义

结果校验与合并在 [`hookResults.ts`](../../packages/plugins/src/hookResults.ts),运行器是 [`runner.ts`](../../apps/server/src/plugins/runner.ts),编排在 [`hookEvents.ts`](../../apps/server/src/plugins/hookEvents.ts)。

- **默认失败放行。** 退出码非 0、超时、输出过大、输出不合 schema 都算失败,不产生决定。这是规范的默认。
- **`fail_closed` 只对能拒绝的事件生效。** 插件开了"失败即拒绝",它的 UserPromptSubmit 和 PreToolUse 失败也当拒绝;SessionStart、Stop、PostToolUse 失败照样不表态。
- **任一拒绝即拒绝。** 拒绝时同一事件的上下文作废,理由全部带上。处理器自己给的理由优先于"失败即拒绝"的说明。
- **allow 只认管理员授权过的插件。** allow 会跳过权限确认,等于插件能替用户批准任何操作,所以默认不生效,管理员给这个插件单独打开"允许自动放行"后才算数。deny 总是生效。agent 没有放行通道时(omp、DeepSeek、Kilo),allow 只是不拦。
- **桥接连不上 zulv 就不表态。** 桥接脚本和扩展一律退出码 0、没有输出,连 `fail_closed` 的插件也拦不住。pi 的扩展抛错会拦下工具,所以 pi / omp 的扩展吞掉一切错误。
- **原生 hook 的超时要比 zulv 的处理器上限长。** 由 zulv 判超时、记运行记录,不能让 agent 先把桥接杀掉。agent 自己的默认超时更短时(omp 的扩展处理器)要显式调高。
- **有 UserPromptSubmit 处理器时插话改走排队。** 插话直接送进正在跑的回合,就没有机会先跑它。见 [turns.md](./turns.md)。
- **等 Stop 处理器时 run 保持 running。** 这期间用户点停止由 hook 那边立刻收尾,不去打断 agent(它的回合已经结束,去打断会招来看门狗杀会话)。队列里有用户的消息时不续轮:规范允许"更新的用户指令"挡住续轮,这样也不用给排队的 run 重排序号。

## 桥接接口

agent 的原生 hook 起 zulv 写出的桥接脚本([`bridge.ts`](../../apps/server/src/plugins/bridge.ts)),进程内扩展型的 agent 由生成的扩展直接发请求;两者都把原生输入原样 POST 给回环接口 `/plugin-hooks`([`hookBridge.ts`](../../apps/server/src/plugins/hookBridge.ts)),由 `@zulv/plugins` 的 `bridgeFormats/` 按 agent 翻译成规范输入并渲染回原生输出。

- **令牌每个会话一个,会话关闭即作废。** 令牌只在内存里,开会话时签发,关会话时按线程吊销,和 zulv MCP 的令牌同样做法。令牌和地址放在 agent 进程的环境变量里,hook 进程继承;所以 agent 自己的 shell 也看得到。pi / omp 的扩展读完就从环境里删掉,bash 子进程看不到。
- **带 `Origin` 的请求一律拒绝。** 接口在回环地址上,浏览器里的网页能借 DNS rebinding 打到它;agent 的桥接不带 `Origin`。
- **认不准就不给 `tool_profile`。** 原生字段照传,画像省略。每个 agent 的格式一个文件、有测试。
- **桥接命令字符串要保持不变。** Codex 按命令内容记信任哈希,会话信息只能走环境变量,不能拼进命令。

## 各 agent 的投递

只写原生机制和坑;实测过程、工具名映射和没测的项见 [agents.md](../../plan/plugins/agents.md)。真回合的探针是 [`plugin-probe.ts`](../../apps/server/scripts/plugin-probe.ts)(会耗额度)。

- **Claude**(claude-agent-acp 0.113.0 / 0.120.1,2026-12 实测):技能是只含 `.claude-plugin/plugin.json` 和链到副本 `skills/` 的壳插件,hooks 写进会话级设置,都经 ACP `_meta.claudeCode.options` 传,`session/load` 带同样的 `_meta` 接回仍生效。要同时挂 `PostToolUseFailure`;`Skill` 工具本身也会触发 Pre/Post。
- **Codex**(codex-acp 2.18.0 / Codex 0.180.0,2026-12 实测;固定的 2.16.1 也过了):技能必须**复制**进 `additionalDirectories` 给的目录的 `.agents/skills/`,链接出去的不列,且这个目录会被当成可写、受信任的工作区。hooks 放 `CODEX_CONFIG` 环境变量,要带信任哈希(起一次 codex-acp 问 `_codex/hooks/list` 取得,按启动命令和配置缓存,[`codexTrust.ts`](../../apps/server/src/plugins/codexTrust.ts))。PreToolUse 回 allow 会被当成 hook 失败,放行只能经 PermissionRequest,它没有调用 id,所以 zulv 记下 PreToolUse 放行过的调用再按线程、工具名和输入对上。
- **pi**(pi 1.12.0,2026-12 实测):每个技能一个 `--skill`,hooks 是 `-e` 扩展的 `tool_call` / `tool_result`。pi 没有权限确认,allow 不用做什么。
- **omp**(omp 19.9.0,2026-12 实测):和 pi 同一个扩展、同样的 `--skill`。扩展处理器默认 30 秒超时,用 `--config` 覆盖层调高。扩展不能放行;要放行得按调用 id 自动回 ACP 权限请求,id 对不对得上没核实,所以没做。MCP 工具名 `mcp__<服务>_<工具>` 拆不准,不给 mcp 画像。
- **opencode 2.x**(opencode 2.7.0,2026-12 实测):技能和生成的插件目录都写进 `OPENCODE_CONFIG_CONTENT`,和用户的值合并;不能用 `OPENCODE_CONFIG_DIR`,它会替换整个全局配置目录。按版本只接 2.x:服务端刚重启时健康检查还没读到版本,接回的会话曾因此没带插件,所以读不到就当场跑 `--version`。1.x 配置格式不同、本机没装,没接。
- **Qoder**(qodercli 1.2.4,2026-12 实测):hooks 协议和工具名同 Claude,桥接复用 Claude 的格式;每个有技能的插件一个 `.qoder-plugin` 壳、工具 hooks 一个壳,各一个 `--plugin-dir`,不要求信任工作区。国内版 qoderclicn 和 `disableAllHooks` / `headlessFastMode` 没测。
- **DeepSeek Harness**(deepseek-acp 0.15.0,2026-12 实测):`DEEPSEEK_ACP_PLUGINS` 挂两项,接在用户原值后面:它自带的技能目录插件(关掉默认根,免得重复列用户自己的),和 zulv 写的 Cordis 插件。不用官方的 Claude 式桥接:它在 dsh 沙箱里跑且不设 `PLUGIN_ROOT`。被拒的调用 dsh 也走 post-execute,插件要记下被拒的调用、不报 PostToolUse。不认 `additionalDirectories`。
- **Factory Droid**(droid 1.42.0,2026-12 实测):hooks 写进每个会话的 `--settings` 文件,它是运行时级配置,项目的 `.factory/` 关不掉;1.42 以前的版本不接 hooks(0.233.0 连 MCP 都不声明)。没有经 ACP 的原生技能通道,用 `skill` 工具。MCP 工具名是三个下划线的 `<server>___<tool>`,`mcp__` 别名只对 matcher 认;失败的调用不发 PostToolUse;子 agent 的调用也走同一份 hooks。
- **Kilo**(源码 7.8.40 核对,未实测):投递写好了但没打开,本机没登录跑不起回合。`KILO_CONFIG_DIR` 是追加一个配置目录,内联的 `skills.paths` 会盖掉用户的列表;用户自己设了这个变量就只能不接。登录后跑通 `plugin-probe.ts` 再开。
