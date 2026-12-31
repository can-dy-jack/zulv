# 回退与分支

这篇管编辑消息、重新生成、重试和分支到新对话。zulv 这边的对话总是能截断或复制;难的是 agent 那边的会话:能在 agent 自己的会话上截断或复制就原生做(工具结果原样保留,prompt 缓存还能用),做不到就开新会话,把截断后的对话写成文字交给它(交接见 [providers.md](./providers.md#换-provider-与上下文交接))。文件的还原和对话的截断是两件事,还原只做能确认安全的那部分。

## 回退

- **回退是原地截断。** 编辑、重新生成、重试都是同一个命令 `thread.rewind`:丢掉指定的这一轮及之后的回合(总是末尾连续的一段),在截断后的状态上发一条新消息;不带新文本就是原样重发。它和发消息共用 [`decide.ts`](../../apps/server/src/orchestration/decide.ts) 里同一段起回合的逻辑,编辑第一条消息会重新起标题。
- **截断后序号会被复用。** 剩下的回合序号仍是连续的,下一轮会拿到被丢弃那一轮的序号。检查点 ref 按序号命名,所以回退时要清掉序号不小于回退点的 ref,否则新回合会撞上旧快照。
- **有进行中或排队中的回合时拒绝,压缩回合不能当回退目标。**
- **编辑到发送时才生效。** 界面把消息放回输入框,取消、切线程、回合开始都不改任何东西;输入框里的模型和思考强度是线程级设置,照常生效。
- **用户主动重来不算交接。** 回退或分支之后开新会话是预料之中的,时间线不写"换了会话"的提示;只有这一轮同时换了 Provider,才照常画成交接。

## 还原文件

回退可以顺带撤销本对话从这一轮起改过的文件([`checkpointRestore.ts`](../../apps/server/src/workspace/checkpointRestore.ts)),默认不还原。

- **只还原能确认是本对话改的。** 文件要在被丢弃的回合里改过,且从第一次改它起在这些回合之外没再变过,才写回第一次改它之前的内容。否则整个文件跳过,不做文件内合并:对话之外又改过的、同一工作树的别的线程在重叠时间里也改过的、分支线程和原对话共用目录时复制来的回合改的,都跳过。
- **回合运行期间用户手改的分不出来。** 检查点只在回合边界拍,这段时间里人和 agent 的改动混在一起,会被当成 agent 的一起还原。
- **同一工作树有别的线程在跑时拒绝。** 正在跑的回合随时会写文件,判断"之外有没有再变过"不成立。
- **还原前先拍整个工作区的快照**(`refs/ade/checkpoints/<thread>/restore-<时间戳>`),时间线提示找回命令,删线程时才清。
- **检查点的提交说明里带毫秒时间。** 判断两个线程的回合是否重叠靠它,改检查点的提交说明格式时要保留。

## 分支到新对话

- **分支是复制,不共享。** `thread.fork` 在同一个事务里把源线程到分支点为止的回合、条目、附件文件和工具详情复制成新 id;被取消的回合不复制,其余重新编号。Git 项目还要复制检查点 ref,之后在新线程里回退、看 diff 才有基准。
- **worktree 线程分支后到第一次用到时才建 worktree。** 从分支点那一轮结束时的检查点的父提交(也就是当时的 HEAD)切出,再把检查点里的文件铺进去作为未提交改动,所以新 worktree 和分支点当时的工作区一样;基准分支沿用源线程的。本地线程和源线程共用项目目录,无项目线程开空目录。worktree 本身见 [worktree.md](./worktree.md)。

## agent 侧:原生分支还是交接

适配器在 `capabilities.branching` 声明自己能不能原生分支。这个能力只在服务端用,不下发给界面。没核对过的 ACP agent 不开:声明了却在运行时失败,比老老实实交接更糟。开关在 [`agents.ts`](../../apps/server/src/agents/agents.ts) 的 `branchingOf`,会话这一侧的记账在 [`providerSessions.ts`](../../apps/server/src/provider/providerSessions.ts)。

- **原生截断要锚点。** 每个回合发 prompt 前后记下 agent 报的"这条 prompt 之前"的位置,存在 `provider_run_anchors`。锚点只对当前这一脉会话有效:开了无关的新会话(id 变了、没接回、分支没做成)就清掉。
- **回退时逐个 agent 处理会话。** 没看过被丢回合的会话原样留着;看过的,如果它在被丢回合里最早那一轮有锚点,就记下"截到这里",下次开会话时做;没有锚点就作废,下一回合开新会话走交接。
- **分支到新对话只复制有锚点的会话。** 没有锚点的会话(不能原生分支的 agent、这个功能上线前的会话)如果也复制过去,两个线程会接回同一个 agent 会话,互相写乱。源会话自己还有没做完的截断时也不复制,它现在的样子和记录对不上。
- **分支点之后源线程里没有这个 agent 的回合,就整段复制;有,就复制后截到那一轮之前**(要有锚点,没有就不复制)。
- **待做的分支在下次开会话时做,做不成就当新会话。** 做成了换成新的会话 id、保留游标;做不成不报错,走交接。
- **只能整段复制的 agent 效果打折。** 它们没有游标,锚点一直为空:从最新一轮分支到新对话能原生复制;回退和从中间分支都退回交接。
- **接回时优先回放。** 用游标的 agent 只在本进程里报过东西之后才给下一个 prompt 的游标,所以接回优先 `session/load`(回放历史)而不是 `session/resume`,否则接回后的第一轮没有锚点。

用 fake agent 守着这些规则的测试是 [`acpBranching.test.ts`](../../apps/server/test/acpBranching.test.ts)、[`piBranching.test.ts`](../../apps/server/test/piBranching.test.ts) 和 [`rewind.test.ts`](../../apps/server/test/rewind.test.ts)。

## 各 agent 的原生分支

游标这一套用的是 ACP 的 Session Cursors 草案:`cursor_update` 报一个不透明的 `cursorId`(不能解析)和它支持的操作(`fork`、`rewind`);`session/rewind` 原地截断,`session/fork` 带 `cursorId` 复制到那个位置。

- **pi**(pi 1.10,2026-12 实测):不走 ACP。截断是 RPC `fork(entryId)`:从那条用户消息之前另起一个随机 id 的新会话,当前进程切过去,entry id 保持不变。复制是启动参数 `--fork <源会话> --session-id <新 id>`,跨 cwd 也能按 id 找到源会话。锚点是发 prompt 前紧挨着读的 `get_fork_messages`:pi 按顺序处理命令,读到的是 prompt 进会话之前的条数。老版本没有 `get_fork_messages`,就没有锚点。
  - `--session-id` 按 cwd 查找:换了 cwd 接回不到,pi 会静默开一个空会话,不报错。
  - `--session-id` 给的 id 已存在就接回,不存在就新建。会话记录被删(回退、兜底压缩重置)后如果还用原来的 id,pi 会接回带着要丢回合的老会话,也不会交接;所以这种情况下要换一个新 id。
- **Claude**(claude-agent-acp 0.113、0.118 核对):
  - 一个回合报两个游标:收下 prompt 时报"这条之前"的(有 `fork`,0.118 起客户端声明了 rewind 还有 `rewind`),回合结束、响应之前再报一个"对话末尾"的(只有 `fork`)。所以只认回合还没有任何输出时报的当锚点候选;整个回合没输出又只报了一个时分不清是哪个,不用。
  - 会话的第一条 prompt、`session/resume` 接回后的第一条都没有游标。
  - `session/rewind` 从 0.118 才有(内置安装的版本见 `agents.ts`),游标在最近一次压缩之前时它也不肯。做不到就关掉原会话,退回 `session/fork` 在游标处复制一份。
  - **SDK 的 fork 会把每条消息的 uuid 换成新的。** 复制出来的会话上,之前回合的游标都不认了:之后回退到那里,rewind 和 fork 都失败,只能开新会话交接。
- **Codex**(codex-acp 2.16.1,2026-12 实测):游标是 `before:<turnId>`(回合开始、还没输出时报,线程能截断时带 `rewind`)和 `after:<turnId>`(回合结束,只有 `fork`);会话的第一个回合没有游标。新进程里 `session/load` 再 `session/rewind` 能原地截断,之后模型只记得截断前的内容。和 Claude 不同,复制出来的会话 turn id 不变,之前回合的游标还认。2.16 之前没有标准的 `session/rewind`,游标只有 `fork`,截断走 fork 的退路。
- **DeepSeek Harness**(deepseek-acp 0.14.0,源码核对 + 实测 probe):游标是 `before:<用户消息 id>`,只有 `fork`;每轮恰好一个,都在首个输出之前到达。第一轮、插话进去的消息、命令起的回合没有游标。它的原地截断是 AIR 扩展 `_session/rewind`,要客户端在 `initialize` 声明 `_meta.jetbrains.air` 的 `sessionRewind`;zulv 不声明,因为声明了会把 `sessionFailure` 结构化失败记录等一整套 AIR 行为一起打开。所以标准的 `session/rewind` 对它是 -32601,截断走 fork 的退路(会话 id 换新)。回合进行中它拒绝 fork。游标只在客户端手上有那条消息时宣告,接回要回放才有锚点。0.13.0 及更早声明了 `session/fork` 但没有 `cursor_update`,收不到锚点,效果等于只能整段复制,无害。
- **opencode**(2.5.1 实测):只有整段的 `session/fork`,复制出的会话带着历史、之后和原会话互不影响;没有游标和 rewind,所以接回照旧用 `session/resume`,不为游标改成回放。1.x 不声明 `sessionCapabilities.fork`,做不到原生复制。
- **Mistral Vibe**(vibe-acp 3.2.3,源码核对 + 实测):整段 fork 加 load 往返实测成功、历史完整;不带 `_meta.messageId` 的 `session/fork` 复制到源会话最后一个已结束的回合。它另有 `_rewind/preview` / `_rewind/to` 扩展,锚点是用户消息的 messageId,但 messageId 由 vibe-acp 自己生成,只对 Mistral 的 VS Code 客户端回显:普通客户端收不到 `user_message_chunk`,回放里的 messageId 是合成的 `imported-N`,`_rewind/preview` 认不得。zulv 拿不到锚点,要支持得等上游接受客户端传入的 messageId 或对普通客户端回显。
- **Antigravity**(1.6.1 实测):只有整段的 `session/fork`,复制出的会话记得之前的对话。
- **Kiro**(kiro-cli 3.13.0 实测):声明了 `sessionCapabilities.fork`(带 `_meta.kiro.messageId`),没有游标和 rewind,按整段复制处理。
- **Qoder**(qodercli 1.1.86 实测):发过消息后 `session/fork` 复制出的会话带历史、之后互不影响;`session/rewind` 返回 Method not found。
- **Factory Droid**(droid 1.42.0 实测):声明了 `sessionCapabilities.fork`,复制出的会话带着历史。0.233.0 不声明 fork,退回交接。
