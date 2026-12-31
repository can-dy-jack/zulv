# 上下文

这块管线程当前会话占了多少上下文、压缩(手动和自动)、上下文大小,以及上下文构成的探测。数字以 agent 报的为准:zulv 只在 agent 从没报过占用时按文字粗估,构成从不自己估。本对话累计的 token、费用和用时归 [usage.md](./usage.md)。

## 占用

- **上下文是"当前会话"的口径。** 它描述 agent 眼下这个会话,和整个线程、所有 agent 累计的 token / 费用不是一回事。线程换了 agent,旧会话晚到的用量丢掉;换 agent 时占用和选过的上下文大小一起清掉,两者都属于旧 agent。
- **agent 报的优先,从没报过才估。** 估算在回合结束时按最近一次压缩之后的文字算,偏低(系统提示和工具输出看不到)。窗口大小不知道就不估:估出来的数既算不出占比,也触发不了自动压缩。没有的数据整行不出,不画 0。入口是 [`ingestor.ts`](../../apps/server/src/provider/ingestor.ts) 的 `context` 和 `estimate`。

标准来源是 ACP 的 `usage_update` 和 pi 的 `get_session_stats`。和标准不一样的:

- **Grok**:不发 `usage_update`,用量只在回合末 `session/prompt` 结果的 `_meta` 里。顶层的 `totalTokens` 是回合结束时窗口里的 token 数;`_meta.usage.totalTokens` 在 2.0 是回合里各次模型请求的累加,带工具调用时会成倍于真实占用,只在没有顶层值的旧版本上兜底。金额只有 1.x 报(`costUsdTicks`,10¹⁰ ticks 一美元)。窗口大小在模型列表每个模型的 `_meta` 里,2.0 选过档位后当前档和默认值是两个字段,要取当前档。
- **Kiro**(kiro-cli 3.14.0 实测):不发 `usage_update`,只在 `session_info_update` 的 `_meta.kiro` 里推总占用和各分类的百分比(相对模型窗口),所以占用要按窗口换算,窗口不知道就当没报。
- **Mistral Vibe**(vibe-acp 3.2.3 源码核对 + 实测):只有标准的 `usage_update`,但它的 `size` 是自动压缩阈值,不是模型标称的窗口,所以圆环上的占比表示离它自动压缩还有多远。

## 上下文构成

- **只显示 agent 给的精确数据。** 系统提示、工具定义、记忆文件这些 zulv 看不到,自己估只会误导。agent 的输出格式变了、解析不出来,就退回只画占用条。
- **结果存库。** 探测要有开着的会话,服务端重启或会话关掉以后就探不了;只放内存的话,构成会在对话结束一阵后消失。所以每个线程最近一次的结果存进 `context_breakdowns` 表,照常显示并写明测量时间;换了 agent 就不再给旧结果。
- **只在用户看得见、结果过期时探。** 每次 `/context` 都会在 Claude 的会话记录里留一条本地命令,所以探测由客户端在这一组可见时发起,不由服务端定时跑;同一状态(最近结束的回合加已用 token)不重复探,并且限频。会话没开着时不为它起 agent 进程,有回合在跑时也不探,两种情况都只给存下的结果。入口是 [`contextInspect.ts`](../../apps/server/src/usage/contextInspect.ts)。
- **`/context` 探测本身是一次 prompt。** 探测期间来的消息和压缩排在它后面。Claude 收到任何 prompt 都会撤回"下一步建议",探测引起的撤回不转给上层。

各 agent 的格式,解析在 [`acpContext.ts`](../../packages/provider-acp/src/server/acpContext.ts):

- **Claude**(2026-12 核对):`/context` 是本地命令,Claude Code 自己数、不调模型。SDK 模式下回 Markdown(`**Tokens:** 13.2k / 1m` 一行加 "Estimated usage by category" 表),内容是回合之外的 `agent_message_chunk`。deferred 的工具不占上下文;Free space、Autocompact buffer 是剩余和预留,不是分类。
- **omp**(omp 19.8,2026-12 核对):`/context` 回纯文字:头一行是窗口大小和占比,下面每类一行,0 的不列。它不报已用总数和模型名,已用是各类之和;`Auto-compact buf` 和 `Free` 是预留和剩余。
- **Kiro**(kiro-cli 3.14.0 实测):构成随 `session_info_update` 主动推送,不用发命令。每类带 `tokens` 和 `percent`,但第一次模型请求之后 `tokens` 就对不上(实测某类报 7 token,实际占 0.6%,约 6000),只用百分比,按窗口换算成 token。

## 压缩

- **压缩是一种 run。** 它和消息一样排队,在时间线上是一条压缩条目;手动和自动只是触发方式不同,走同一条路。
- **能原生压缩就让 agent 压,否则兜底。** 原生压缩是 ACP 发 `/compact`、pi 调 `compact` RPC;保留说明只在 agent 的 `/compact` 声明了参数时带上。ACP agent 有没有 `/compact` 要等它公布命令列表才知道,所以新会话压缩前先等它报完。会话接不回(agent 不记得之前的对话)时原生压缩没有意义,也走兜底。兜底是让 agent 写一份摘要:这个回合的回复写进压缩条目,不当作回复;有摘要才算成功,成功后重开会话,下一回合从这份摘要开始做文字交接(交接见 [providers.md](./providers.md))。选哪条路在 [`executors.ts`](../../apps/server/src/orchestration/executors.ts)。
- **要声明 `clientCapabilities.session.compaction`。** 不声明的话 agent 不发 `compaction_update`,只用一段普通文字说压缩完了。agent 在普通回合里自己压缩的(ACP 的 `compaction_update`、pi 的 `compaction_start` / `compaction_end`),记成自动压缩。

不发 `compaction_update` 的:

- **omp**(omp 19.8 源码核对,2026-12):手动压缩没有任何结构化进展,`_omp/compaction/*` 只报自动压缩,`/compact` 的结果只是一句话,由 [`acpCompact.ts`](../../packages/provider-acp/src/server/acpCompact.ts) 认出完成(可带压缩前后的 token 数)、失败和没压(会话太短、刚压过、参数不对)。它的 `/compact` 第一个词是压缩方式(参数提示是 `[remote|snapcompact|…] [focus]`),用户的保留说明恰好以方式名开头时要加前缀,免得被当成方式。用真实 omp 核对过"会话太短"那一句;成功那一句只有单测。
- **Mistral Vibe**(vibe-acp 3.2.3 源码核对 + 实测):命令列表实测带 `compact`,走原生压缩。手动 `/compact` 发两张工具卡:摘要卡(标题固定是 "Compacting conversation history...",完成时 content 里是摘要正文)和检查点卡(`_meta.checkpoint_kind` 是 `"compaction"`,rawInput 带 trigger);自动压缩只有检查点卡。适配器把卡片合成一条压缩条目,卡片本身不显示:检查点卡在线上可能一直不完成,显示出来会一直转圈。

## 自动压缩

- **只替不会自己压缩的 agent 压。** 否则会和 agent 自己的压缩撞车。判断是启发式的:ACP agent 实现了 `/compact` 就当它快满时会自己压(Claude Code、Codex 是这样),pi 读它的 `autoCompactionEnabled`。没有逐个 agent 核对过,有 `/compact` 却不会自动压缩的 agent,zulv 也不会替它压。
- **在结束 run 的同一个事务里开压缩 run。** 这样排队的消息一定等压缩结束、按原顺序开始,中间插不进别的;hook 要求续轮时续轮优先,压缩等续轮结束后再判断。判断看回合结束时的占用,所以结束 run 之前先把节流中的用量写进库。规则在 [`decide.ts`](../../apps/server/src/orchestration/decide.ts) 的 `autoCompactionAfter`。

## 上下文大小

- **选择存在线程上,每回合开始前设到会话上。** agent 那边这个选项和思考强度一样只属于当前模型和会话,所以不能设一次就算。agent 不接受只提示,回合照常,用它自己的设置。
- **ACP 的通用做法**是改 `category: "model_config"`、名字或 id 带 context、每个取值都是 token 数的那个 select。
- **Grok**(grok 2.0.25 实测):2.0 没有这个配置项,档位在模型的 `_meta` 里,设置走 `session/set_model` 的 `_meta.contextWindow`;它按模型声明的档位校验,对整个会话生效,不重置速度档和思考强度。
- **Claude**(claude-agent-acp):没有上下文大小选项,而是把 1M 版本当成另一个模型 id(`opus` 和 `opus[1m]`)。zulv 把成对的两项折成一个能选上下文大小的模型,选 1M 时换成 `[1m]` 的 id,见 [`contextVariants.ts`](../../apps/server/src/agents/contextVariants.ts) 和 [models.md](./models.md)。
- **pi** 不能选上下文大小。
