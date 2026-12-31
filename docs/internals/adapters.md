# 适配器里的协议差异

这篇收各 agent 在 ACP 和 pi 协议上和标准不一样、或标准里没写清的地方,以及我们为什么这样接。入口是 ACP 的 [`acpAdapter.ts`](../../packages/provider-acp/src/server/acpAdapter.ts)、工具展示的 [`acpToolDetail.ts`](../../packages/provider-acp/src/server/acpToolDetail.ts) 和 pi 的 [`piAdapter.ts`](../../packages/provider-pi/src/server/piAdapter.ts)。最要紧的边界:只给核对过的 agent 开对应的适配器选项(开关在 [`agents.ts`](../../apps/server/src/agents/agents.ts) 里按来源认),没核对过的别猜。

原生分支见 [branching.md](./branching.md),压缩和上下文构成见 [context.md](./context.md),用量口径见 [usage.md](./usage.md),回合里的提问、审批和自发回合见 [turns.md](./turns.md)。

## 客户端声明决定 agent 发什么

很多 agent 行为取决于 `initialize` 里客户端声明了什么,不声明时它们会退化成别的形状,而且不报错。改 `initialize` 的声明前,先看下面这些依赖。

- **`session.notices`**:不声明时 Claude 把 MCP 没起来、hook 警告、换了兜底模型这类提示当引用块混在正文里;声明后发成结构化的 `notice`,`info` 级的它自己就不发了。
- **`elicitation.url`**:不声明时 codex-acp 遇到 MCP 服务要 OAuth 登录就直接放弃。
- **`elicitation.form`**:不声明时 Claude 直接禁用 AskUserQuestion 工具。
- **`plan`**(只给 codex-acp 开):声明后计划模式写的计划随写随发,否则写完才作为一整段回复出来。
- **`subagents`**(只给 codex-acp 开):不声明时子 agent 在做什么完全看不到,只有一条派出它的工具调用。
- **`_meta.terminal_output`**(只给 deepseek-acp 开):不声明时 deepseek-acp 把命令输出降级成围栏文本块。
- **`terminal: false`**:codex-acp 对没声明终端的客户端改用 `_meta` 分块发命令输出,见下文。

## 工具调用的展示

- **Codex**(codex-acp):对没声明终端的客户端,命令输出只在 `tool_call` / `tool_call_update` 的 `_meta.terminal_output_delta` 里分块发(Zed 的写法 `terminal_output` 也认),`content` 里只有一个 `{ type: "terminal" }` 占位,所以输出要放回占位的位置。退出码在 `_meta.terminal_exit`(终端命令)或 `rawOutput.exit_code`(读文件、列目录这类,没有 terminal 块);只有退出码的 `rawOutput` 不当 JSON 显示。
- **Codex 的图片**:工具 `content` 里的图片(生图)要进时间线;但 kind `read` 和 MCP 工具(codex-acp 标 `_meta.is_mcp_tool_call`,Claude 的标题以 `mcp__` 开头)回的图片是给模型看的,不放进时间线。`content` 里有图片时不退回显示 `rawOutput`,里面是 base64。
- **DeepSeek Harness**(deepseek-acp 0.14.0,实测 probe):终端卡片走同一套 Zed `_meta` 约定。调用侧 `_meta.terminal_info` 带 cwd;结果更新不带 `content`,输出整份在 `_meta.terminal_output`,退出码和信号在 `_meta.terminal_exit`。
- **Antigravity**(1.6.1 实测):
  - 文件工具的标题是从别处算的相对路径(`File ../../../../tmp/x/a.txt`),同一个调用的别的更新里又是 `File a.txt`,所以给人看的路径改用 `locations` 里的那个,别的标题不动。
  - `run_command` 的命令参数叫 `CommandLine`;输出开头固定有一段 `Command exited with code N.` 加 `Command output:`(退出码另在 `rawOutput.exit_code`),换行是 CRLF。
  - diff 只给 `newText`,覆盖和局部修改都是整份新内容。所以 kind `edit` 的调用第一次带位置时(执行之前)先读一下原文件,diff 没给 `oldText` 时拿它当原内容。这对所有 ACP agent 生效,给了 `oldText` 的不受影响。
  - 没有 `auth/status`。账号的套餐名只在 `session/new` 响应的 `_meta.antigravity.tier.name` 里(如 `Google AI Pro`)。
- **pi**:
  - 模型还在生成参数时(`message_update` 里的 `toolcall_start` / `_delta` / `_end`)卡片就该出来,之后的执行事件更新同一个 id 的卡片。因为卡片出现得早,工具时间要用 `tool_execution_end.durationMs`,不能从卡片出现算起。
  - edit 的结果 `details.patch` 是 pi 算好的整文件 unified diff,行号是真的,优先用它;老版本没有这个字段。
  - write 的参数只有新内容。执行前读一下原文件,和写进去的一样多半是写完才读到,就还当新文件。
  - codemode 这类在脚本里调的工具带 `parentToolCallId`,是嵌套关系。
  - bash / read 的截断说明 pi 已经写在结果文字里,不用另外提示。

## 子 agent

- **Codex**(codex-acp 2.16.1,2026-12 实测;ACP 的 subagents 草案):子 agent 是独立的子会话,id 不透明(形如 `<主会话>:subagent:<thread>`,不要解析)。主会话或父会话上的 `subagent_update` 报它的名字和状态,子会话自己的更新是 `params.sessionId` 为子会话的 `session/update`。
  - **必须按 `params.sessionId` 分流。** 子会话的 `config_option_update`、`notice`、文字当成主会话的,会弄乱模型和回复;建会话前缓存的更新也要丢掉子会话的。
  - 实测的顺序:派出,`subagent_update` 带 title,然后是子会话的 `config_option_update` / `notice` / 工具调用 / 文字,最后 `state: idle`。主会话里只有一条 "Wait for agent activity" 工具调用,派出本身不是工具调用。
  - `stopReason` 是字符串,`"error"`(原因在 `state.error`)和 `"cancelled"` 算失败。
  - 子 agent 的文字不进主回复,它的结论会作为 `session_message` 回到主会话。子会话可以在之后的回合里继续有动静,卡片信息要跨回合保留。子会话的审批和提问照常,请求的 `sessionId` 是子会话。
- **Claude**:子 agent 自己的流式文字和思考带 `_meta.claudeCode.parentToolUseId`,不进主回复。它的结论会作为派出它的工具调用的输出回来,Claude Code 自己的界面也不显示子 agent 的文字。

## 请求:提问、链接、撤回

- **不挡回合的提问**(codex-acp 的异步提问):`elicitation/create` 带 `_meta.codex.delivery: "async"`,agent 问完接着干活。所以这个请求不随回合结束或打断而撤回,开着它时回合也不算"等待用户"。回答后 codex-acp 自己把答案作为插话(回合在跑)或新的一轮(空闲时,zulv 记成 agent 自发的回合)送回。
- **打开链接的请求**(ACP 的 URL 模式表单,`mode: "url"`):用于 MCP 服务的 OAuth 登录这类。agent 用 `elicitation/complete` 通知用户已在浏览器里完成,这时卡片收掉、请求按接受回掉。只收回合里的 http(s) 链接。没有用真实的 OAuth MCP 服务核对过。
- **agent 撤回请求**(ACP 的 `$/cancel_request`,codex-acp 2.16.1 源码核对,没实际触发过):codex-acp 在它不再等的审批、提问、URL 表单上发,比如子 agent 被取消。协议要求被撤回的请求仍要有回复,所以按取消回掉。异步提问的回合可能早已结束,撤回时只关请求、不动回合。zulv 只收不发:停回合用 `session/cancel`。

## 提示与开场白

- **开场白**:有的 agent 在第一个回合之前就说话。omp(2026-12 实测)在 `session/new` 后约 50ms 说 "MCP server … failed to connect …"(包括 zulv 自己的 MCP),没有回合可挂就会被丢掉。所以第一个回合之前的文字和 notice 收起来,第一个回合(含自发回合)开始时作为提示发出;之后回合外的文字照旧丢。建会话期间到的(`session/load` 回放的历史)、探测 `/context` 的回复、不给用户看的本地命令(如 `setUltracode`)不算开场白。
- **claude-agent-acp 0.118、codex-acp 2.16**(2026-12 核对):开会话后第一回合没有多出提示;切思考强度、换模型、进出计划模式、换权限时都不会误发 `model.changed`。
- **pi 的扩展提示**:扩展的 `notify`、`extension_error`(`Extension <文件名> failed (<事件>): <错误>`)和 `display: true` 的 custom 消息在回合里显示成提示,原文不翻译;回合之外来的丢掉。

## 标题

- **用户改的标题写回 agent**(ACP 的 `session/set_title`,agent 在 `sessionCapabilities.title` 声明了才写,codex-acp 有):这样在 agent 自己的会话列表里也认得出。改名时会话没开着的,下一回合开始前补写。自动生成的标题不写:Codex 自己会起。
- **agent 自己起的标题**(pi 的 `session_info_changed` 等)只在 zulv 的首个标题还在生成时顶上,不覆盖用户的。

## pi 的其它协议差异

- **给 pi 接 zulv 的 MCP**(pi 1.10,2026-12 实测):pi 的 RPC 没有给会话加 MCP 服务的命令,MCP 只能写进它的 `mcp.json` 或由扩展调 `pi.registerMcpServer` 注册。zulv 不碰用户的 `mcp.json`,而是起 pi 时用 `-e` 带一个生成的扩展([`mcpExtension.ts`](../../packages/provider-pi/src/server/mcpExtension.ts))。
  - 服务列表(含令牌)走环境变量,扩展读完立刻删掉,之后 bash 工具起的子进程看不到令牌。
  - 扩展是纯 JS、不 import 任何东西:pi 用自己的加载器读它,不能依赖 zulv 的包。
  - 注册用 `exposure: "direct"`,和 ACP agent 一样把工具直接声明给模型;pi 默认的 codemode 会顺带打开 codemode 工具。
  - 注册不落盘,每次起进程(含接回)都重新签发令牌,会话关掉随之作废。实测 `/mcp` 显示 `zulv: connected, 18 tools (direct)`,环境变量已删。插件的 MCP 走同一个扩展,见 [plugins.md](./plugins.md)。
- **思考强度**:`thinking_level_changed` 说明 agent 自己换了强度,之后的回合要记新的。
- **斜杠命令的来源**:`get_commands` 给每个命令的 `source`(`extension` / `prompt` / `skill`)和 `sourceInfo.scope`(`user` / `project` / `temporary`),输入框据此分组;`temporary` 的不要。ACP 没有这些字段。
- **扩展的界面调用没有对应物**:`setStatus` / `setWidget` 要新的界面位置,`set_editor_text` 要服务端改输入框的通道和覆盖规则,`setTitle` 是终端标题。接之前先想清楚放在哪。
