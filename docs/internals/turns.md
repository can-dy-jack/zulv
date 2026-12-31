# 回合

一个 run 是用户(或 agent 自己)发起的一轮对话,从开始到 `turn.terminal`。这块管回合进行中发生的事:插话、审批和提问、计划模式、上限与重试、agent 自己发起的回合,以及回复文本怎么推给客户端。边界是:回合的开始和结束以 agent 的信号为准,zulv 不替 agent 做主,也不把拿不准归属的输出硬算进用户的回合。回退和分支归 [branching.md](./branching.md),压缩归 [context.md](./context.md),回合用量归 [usage.md](./usage.md)。

## 插话(steering)

插话是一条排着队、同时试着送进当前回合的消息。agent 确认送进去了,它才并进当前 run;送不进去就照常排队,轮到时作为下一轮。所以消息不会丢,也不会发两次。

- **只有 agent 确认才算送进去。** ACP 的 `_session/steering` 固定带 `idleBehavior: "promptRequired"`,只认 `outcome: "injected"`;`promptRequired`(没有能接的回合)、出错、超时都算没接,去掉插话标记、留在队列里。请求带 `promptRequired` 是为了回合恰好结束时 agent 不自己拿这条消息另开一轮,否则就和 zulv 的排队重复了。入口是 [`acpAdapter.ts`](../../packages/provider-acp/src/server/acpAdapter.ts) 的 `steerTurn` 和 [`decide.ts`](../../apps/server/src/orchestration/decide.ts) 的 `steerTarget`。
- **按声明生效,不按名字。** ACP 看 `initialize` 顶层的 `_meta.steering.supported`。形状不一样的声明不认。
- **送进去的消息成为当前 run 的用户消息。** 排队的那个 run 记成 `cancelled` 并指向它并进的 run。插话后的回复另起一段,不接在插话前那段文字后面。插话不是一轮的开头,所以不能从它回退。
- **插话标记是进程内的状态。** 服务端重启后送插话的请求已经不在了,启动时清掉残留的标记(`listSteeringRuns`)。插话中的消息不能编辑或取消,因为它可能正被 agent 消费。
- **默认排队,不默认插话。** 排队的消息还能改成插话、编辑、取消,插进去的撤不回来。
- **已知边界。** 插话请求还在路上时用户停了回合(或看门狗补发了 terminal),排队的 run 可能已经作为下一轮开始,agent 随后又答 injected,这条消息 agent 会收到两次。

逐 agent:

- **Claude**(claude-agent-acp):有 `_session/steering`,在工具边界读到插话;0.113 会打断当前生成。
- **Codex**(codex-acp 固定版本):有 `_session/steering`,等计划审批时回 `promptRequired`。opencode、omp 也有这个扩展。
- **DeepSeek**(deepseek-acp 0.14.0,实测 probe):0.14.0 起无条件声明,契约一致,probe 返回 `injected`。同一版本的"下一步建议"预测和下一条 prompt 争抢同一个 agent 循环,probe 里出现过下一条 prompt 无限期挂起(1 次,之后 6 次没复现,上游竞态)。zulv 的排队消息在回合结束瞬间就发出,正好落在这个窗口里,所以上游修好前不对 deepseek 开下一步建议。
- **Qoder、Factory Droid**(droid ≥ 1.42):没有 `_session/steering`,但声明了原生 prompt 排队(Qoder 的 `promptQueueing`、droid 的 `_meta.factory.promptWhileRunning`)。回合进行中再发一条 `session/prompt`,agent 把它并进当前回合(实测插话内容出现在回合最后的回复里),两个请求都以 `end_turn` 结束。这条路没有"没接住"的回答,所以发出即算送进去,回合等所有 prompt 都返回才收尾。
- **Mistral Vibe**(vibe-acp 3.2.3,源码核对 + 实测):不声明也不实现 `_session/steering`;回合进行中再发 `session/prompt` 被 -31010(`TurnAlreadyRunningError`)拒绝,不排队也不打断;app-server 层的 `turn/steer` 不暴露给 ACP。只能排队,要等上游。
- **fx**(0.0.20,实测 probe):声明的是 `_meta.fx.steering: true`,但没有 `_session/steering` 方法(-32601),回合中再发 `session/prompt` 被 -32600 `Prompt already in progress` 拒绝。它的"插话"是 TUI 里停掉当前轮、在同一会话里回答新消息,ACP 上用不了,只能排队。
- **pi**:RPC `steer` 排进 pi 自己的队列,当前工具调用跑完、下一次请求模型前才送进去,那时发一条用户 `message_start`。每回合第一条用户消息是 prompt 本身,之后的按先进先出对应插话。回合结束或停止时还没送出的要 `clear_queue`,否则 pi 会把它和下一个 prompt 一起发。因为要等工具跑完,"插话中"可能持续很久,期间只能停整个回合。

## 审批与提问

- **每个请求都必须能被拒绝。** 选项和顺序原样来自 agent,拒绝优先用 `reject_once`。
- **权限模式可以替用户自动答,但退出计划不行。** 线程的权限模式在适配器里按请求自动选批准项(完全访问一律批准,自动接受编辑只批准路径都在线程目录里的改动),见 [`acpPermission.ts`](../../packages/provider-acp/src/server/acpPermission.ts) 的 `autoPermissionOption`。kind 为 `switch_mode` 的请求(agent 要退出计划模式)永远问用户:批准它就是批准整份计划。
- **提问走 ACP 表单请求。** 适配器在 `initialize` 声明 `elicitation`,agent 的 `elicitation/create` 翻成提问卡,跳过回 `decline`,打断回 `cancel`。Claude 的 `AskUserQuestion` 要客户端声明了表单能力才不被禁用。各家的"其他"自由文本字段写法不同(Claude 是 `<key>_custom`,omp 的 ask 是 `<key>__other`),解析在 [`acpElicitation.ts`](../../packages/provider-acp/src/server/acpElicitation.ts)。
- **pi 没有权限请求。** 扩展里的"要不要执行"全靠扩展弹窗(`extension_ui_request`),所以 pi 的权限模式管不到它,`approvals` 能力是 false。弹窗翻成一题的提问;回合之外来的弹窗直接取消。
- **pi 弹窗的超时 pi 自己处理、不通知客户端。** 扩展给了 `timeout` 时 pi 到点按默认值继续,适配器得自己计时、到点发 `request.closed` 收掉卡片。
- **打断 pi 要先 abort 再取消弹窗。** 弹窗没带 abort signal 时 abort 结束不了它,回合会卡住。

## 权限模式

线程的权限模式分两层落地,都在 [`acpPermission.ts`](../../packages/provider-acp/src/server/acpPermission.ts):客户端策略(权限请求到达时按模式自动批准还是问用户)加尽力而为的原生切换(agent 声明了 session mode 时切到对应档)。它不是 agent 的沙箱,界面文案别这么承诺。

- **旧线程没有这个字段:当作受监督,并且完全不去动 agent 自己的模式。** 线程上没选过的设置一律不替 agent 改。
- **自动接受编辑只认路径确定在线程目录里的改动。** 路径不明、符号链接指到目录外,都照常问。请求里不带路径的 agent(DeepSeek Harness 的请求只有 toolCallId 和允许 / 拒绝),客户端策略只能问。
- **智能审批一律问。** 分类器在 agent 那边,能自动放行的调用根本不会发请求过来,zulv 收到的已是 agent 认为有风险的。这一档只在 agent 声明了对应的原生模式时才出现在菜单里。
- **原生模式只认含义明确的 id。** 对不上任何一档的,回到会话开始时 agent 自己的模式,不猜。没有权限请求的 agent(pi)这个控件置灰。
- **Codex**(codex-acp):默认的 `agent`(Auto review,guardian 模型代替用户审批)不对应任何一档;没有分类器档,智能审批退到最严格的 `read-only`。
- **Factory Droid**(0.233.0 实测):`auto-low` / `auto-medium` / `auto-high` 分别对应自动接受编辑、智能审批(agent 侧按风险分级)、完全访问;`spec` 是计划档,不映射权限模式。
- **DeepSeek Harness**(deepseek-acp 0.14.0 实测):`workspace-write`(它部署时的默认)下工作区和系统临时目录内的写入一个权限请求都不发,不映射的话"受监督"对工作区内编辑形同虚设;`read-only` 下每次写入都变成升级审批请求。它和 codex 有同名档位,靠模式里有没有 `agent-full-access` 区分。
- **fx**(0.0.20 实测):`auto` 是"自动安全审查",语义和自动接受编辑不同,不映射。**它的模式切换会写穿全局配置**:`session/set_mode` 和改 `mode` 配置项都会改写 `~/.fx/settings.json`,用户在终端里直接用 fx 也跟着变,所以切成功后要在时间线里提示用户(`agents.ts` 的 `modePersistsGlobally`)。

## 计划模式与待办

- **计划模式和权限模式是两个轴。** 线程的 `planMode` 和 `runtimeMode` 分开存、分开切。agent 那边也不一定在同一组配置里:Codex 的计划在 `collaboration_mode`,DeepSeek Harness 的权限在 `sandbox`、计划在 `modes`。认各家计划档的逻辑在 [`acpPlanMode.ts`](../../packages/provider-acp/src/server/acpPlanMode.ts)。
- **run 的 `planMode` 记的是回合开始时会话真的切进了计划模式。** 中途开关不改它。
- **ACP 的 `plan` 更新是待办清单,不是计划正文。** 计划正文来自退出计划模式的 `switch_mode` 工具调用:参数里的 `plan`(Claude)、参数指向的计划文件,再不行用工具调用内容里的文字。
- **Antigravity** 不走 ACP 的 `plan`。待办清单是工具 `update_steps`(每次整份),转成待办、不出工具卡片。计划模式下它不调退出计划的工具,而是把计划写成要用户审阅的 Artifact(`write_file` / `edit_file` 的参数带 `ArtifactMetadata.RequestFeedback: true`)后结束回合,计划正文从这次写入里取。

## 上限与自动重试

- **被上限截住是"完成"的一种。** `turn.terminal` 的 `limit` 区分写到输出上限(ACP `max_tokens`、pi 最后一条助手消息 `stopReason: "length"`)和调模型次数到上限(ACP `max_turn_requests`),只在 completed 时有意义,摄取在回合末加一条提示。
- **重试统一成 `retry.updated`。** 一轮重试一条提示,等待中、成功、失败、取消都更新同一条。各家只有部分信号,规则是:没有结束通知的,回合里再有模型输出才算成功;没有最大次数的,不写"第 N/M 次";回合结束时还开着的重试按回合结局收尾(完成算成功、失败算失败、停止算取消)。

逐 agent:

- **pi**:`auto_retry_start` / `auto_retry_end`,没有 end 又来 start 是同一轮的下一次。停止按钮的 abort 会取消 pi 的重试等待,所以不用另接 `abort_retry`。压缩的 `summarization_retry_*` 没接。
- **omp**:扩展通知 `_omp/retry/start|end`,语义同 pi。它的自动压缩也不发 `compaction_update`,而是 `_omp/compaction/start|end`,只给压缩前的 token 数、没有摘要。
- **Codex**(codex-acp):重连写在 `session_info_update._meta.codex.error`,`message` 是 `Reconnecting... 2/5`,真正原因在 `additionalDetails`,带 `willRetry`。没有等待时长,也没有结束通知。codex-acp 自己写的错误正文没有 `messageId`,不能当作"有模型输出"。不带次数的重连(`waiting for network`)和不属于当前回合的错误只当普通提示。当前回合最终失败的原因写在回复正文里,响应只是 `-32603 Codex turn failed.`。入口 [`acpCodexError.ts`](../../packages/provider-acp/src/server/acpCodexError.ts)。
- **opencode**(2.5.1,读 ACP 源码核对):`session_info_update._meta["opencode/retry"]` 安排重试时带次数、下次时间和错误;开始发请求时置 null,这不代表成功,失败了会再安排下一次。没有最大次数。带 `opencode/child-session` 的是子会话的,不算。
- **Mistral Vibe**(vibe-acp 3.2.3,源码核对):扩展通知 `_session/retrying`,只有开始,带原因分类,没有次数和结束通知;次数由适配器自己累加。它的消息块都带 `messageId`。它每 60 秒重发一次 `usage_update` 保活,不能当作模型输出。
- **fx**(0.0.20,实测 probe):`session_info_update._meta.fx.modelResponseRecovery`,`waiting` 是重试前的倒计时(等待时长只在 message 原文里,如 `Offline · retrying in 3s (try 36)`),`retrying` 是请求已发出。`attempt` 是第几次重试,message 里的 try 号比它大 1(把最初那次请求也算进去了)。没有结束通知和最大次数。

## agent 自己发起的回合

`session/prompt` 返回后,有的 agent 会自己再开回合(Codex 的 `/goal` 续轮、后台任务、子 agent 跑完后的续轮)。这些回合没有 prompt 也没有 `stopReason`。不接住的话,更新因为不属于任何 run 被丢掉,审批被自动取消,界面却显示已完成。

- **自发回合是 `origin: "agent"` 的 run,复用普通回合的一切。** 用户这时发消息照常排队,停止照常走 `session/cancel`(它只停当前回合,不结束 goal,见下面的"目标模式"),审批卡照常出。它没有用户消息,时间线靠开头那条提示定位,所以不能从它回退。
- **线程里已有活跃或排队的 run 时不开。** 这时说不清输出属于谁,宁可当过期丢掉。排队的消息开始前会先把还没收尾的自发回合结束。
- **只认明确的信号,ACP v1 没有标准的。** v2 才有 `state_update`,zulv 握手是 `protocolVersion: 1`。状态机在 [`acpAutonomous.ts`](../../packages/provider-acp/src/server/acpAutonomous.ts)(有测试),端到端见 [`agentInitiated.test.ts`](../../apps/server/test/agentInitiated.test.ts)。
- **Codex**(codex-acp 2.2.2、2.13.0、2.16.1 都有):`session_info_update` 的 `_meta.codex.threadStatus.type` 报 `active` / `idle`。实测顺序是 `idle` → prompt 响应 → `active`,但响应和 `active` 谁先到不保证;回合之间的 `idle` 和下一个 `active` 常在同一毫秒到,所以 `idle` 之后要等一小段时间没有 `active` 才收尾,相邻的自发回合合成一个 run。codex-acp 对没跑过任何 prompt 的会话(重启后接回、goal 自动续跑)里的审批直接拒绝。
- **Claude**:`/goal` 在同一个 prompt 里续轮,不需要这套。
- **opencode**(2.5.1 实测):连忙闲信号都没有。父回合返回时还有子 agent 或后台 shell 在跑,它在后台继续转发输出,子 agent 跑完后自己再跑一轮,只推思考、工具和回复,不发开始结束,也不报用量。对它开 `quietTurns`:开过回合以后,回合外到的新输出(不是上个回合见过的消息的尾巴,也不在回放、探测、本地命令里)开一个自发回合,安静一段时间且没有在跑的工具、没有等回答的请求才收尾。判早了只是拆成两个自发回合,不丢内容。这种回合的 token 记不到。
- **Mistral Vibe**(vibe-acp 3.2.3,源码核对 + 实测):loop(`_loops/create`)和 goal(模型工具 `create_goal`)续的回合没有任何开始结束信号,源码注释原文是 "ACP clients cannot see turns the agent starts (loops, goals)",同样开 `quietTurns`。resume 只推 `usage_update` 和命令列表、不回放历史,所以不会误开回合。断线重连后再 attach 的 snapshot reconcile 没实测,是已知风险。
- **已知边界。** 用户消息刚开始、`startTurn` 还没发出的瞬间恰好来了 `active`,自发回合的内容会记到那条用户消息的 run 上。

## 目标模式(`/goal`)

`/goal` 作为 agent 命令发出去,续轮按上一节接住。下面的实测是 claude-agent-acp 0.120.1(Claude Code 2.1.355,第三方模型)和 codex-acp 2.18.0(codex 0.180.0),2026-12-31,脚本是 [`goal-probe.ts`](../../apps/server/scripts/goal-probe.ts)。

- **入口跟命令列表走,暂停和目标栏只给核对过的。** 输入框 "+" 的"目标"只看 agent 有没有报 `goal` 命令,和 `/` 菜单一致。2026-12-31 实测(只握手、建会话)报了的:claude-agent-acp 0.120.1、codex-acp 2.18.0、opencode 2.7.0、devin 3000.18.13、qoder 1.2.4、grok 2.0.31。停目标的方式各家不同,目标栏和停止即暂停只对下面测过的两家开;其余几家停止后是否接着追、续出的回合接不接得住都没测。
- **agent 那边停止不结束目标。** 两家在 `session/cancel` 后都不再自己续,但下一条普通消息跑完就接着追目标。所以停止时还要调 `_session/goal`(Claude `clear`,Codex `pause`;先取消再调,实测之后的消息不再续),见 [`acpGoal.ts`](../../packages/provider-acp/src/server/acpGoal.ts)。
- **对用户,停止是暂停,只有用户取消或目标完成才算结束。** Claude 没有暂停,停止时清掉它那边的目标,"继续"是把原文重新设一遍。Codex 原生暂停;取消时只丢掉 zulv 的记录,它那边留着的暂停目标不会自己续。
- **目标记在 run 上(`Run.goal`),不记在线程上。** 目标栏看最近一个记过目标的回合:在跑是进行中,正常完成就消失,停止或失败是暂停。回退、分支不用另外清理。取消和"不追了"都是打标记而不删字段,否则更早一个暂停的目标会重新冒出来。
- **run 一建就按消息文字记下目标,再由适配器纠正。** 会话建好要几秒,目标栏不能等它。带着交接历史发出去的 `/goal`(刚换过 Provider)不以斜杠开头,agent 不会当命令执行,适配器据此撤掉。
- **目标消息不能带图片,也不插话给 Codex。** codex-acp 解析命令只取第一段文字(源码核对),图片会静默丢掉,所以输入框的目标开关开着时拦住图片。插话里的 `/goal` 它当普通文字,适配器不接,留在队列里。
- **有没有在追目标是推断的。** agent 不向 zulv 报状态,适配器只能从发过的 `/goal` 和回合起止推断,且只记在内存里:服务端重启后 agent 自己恢复的目标认不出来,停止时不会处理。Codex 目标完成后再收到 `pause` 会把它改成暂停,目标栏可能因此把已完成的目标显示成暂停;没有目标时 `pause` 报错。
- **`_session/goal` 不声明任何能力就能调。** `clear` 实测当场停住。动作两家是 `set` / `clear`,Codex 另有 `pause` / `resume`(暂停和继续只在声明了 AIR 的会话上测过)。Codex 的 `set` / `resume` 要等续出的第一轮结束才返回。
- **插话发 `/goal clear`:Claude 生效,Codex 当普通文字交给模型,目标照旧。**
- **目标状态只发给声明了 `_meta.jetbrains.air` 的客户端,别为了它声明。** 它同时换掉工具调用的格式:Claude 的 `tool_call` 不再带 `rawInput`、更新里没有 `toolResponse`;Codex 的终端输出格式和提问选项也不同(后者是源码核对)。Claude 声明了也只在设置和清除时发快照,目标达成后不发 null。
- **Codex 续轮的 token 记不到。** 只有 `/goal` 那条 prompt 的响应带用量。Claude 整个目标是一个 prompt,用量在响应里。

## 回复文本的推送

- **分段推送在服务端做,对所有客户端生效。** 服务端设置 `responseStreaming` 选段落(默认)或实时。段落模式下,还在写的文本只推到最后一个写完的 Markdown 块(空行、闭合的围栏、顶层标题、列表项开头),没闭合的围栏和还没内容的标题先压着。停顿一会儿、条目结束或弹出审批时一次放出全部:用户要看到 agent 为什么要做这件事,才能回答审批。切块在 [`paragraphs.ts`](../../apps/server/src/provider/paragraphs.ts),节流在 [`ingestor.ts`](../../apps/server/src/provider/ingestor.ts) 的 `takeDirtyEvents`。
- **客户端不分模式,一律边收边渲染 Markdown。** 流式时按块拆开、每块单独缓存,只重新解析最后一块,见 [`markdownBlocks.ts`](../../apps/web/src/markdown/markdownBlocks.ts)。
