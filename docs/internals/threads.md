# 项目与线程

这篇管项目的添加和移除、"无项目"线程、新线程草稿、标题、收纳与置顶、侧栏的搜索和筛选,以及导出对话。线程状态(标题、收纳、置顶)都由服务端经命令和事件维护,客户端只显示投影,不自己按时钟或本地状态推算。worktree 线程的创建和清理见 [worktree.md](./worktree.md),分支到新对话见 [branching.md](./branching.md)。

## 项目

- **目录选择走服务端。** 添加项目时列目录用服务端的 RPC,不要给桌面壳加 preload 或原生文件对话框:文件系统归服务端,网页可能跑在别的设备上。
- **项目不走事件日志。** 添加、改设置、移除、打开"无项目"之后,服务端在侧栏订阅里推一份完整的项目列表;断线期间的变化靠重连后的 `listProjects` 补上。新的改项目的 RPC 要调 `subscriptions.notifyProjects()`,否则别的客户端看不到。

### 移除项目

编排在 [`projectRemoval.ts`](../../apps/server/src/workspace/projectRemoval.ts)。

- **只从 zulv 里移除,目录不动。** 它的线程逐个走 `thread.delete`,会话、终端、附件、检查点、worktree 的善后和单独删线程一样;选了丢弃 worktree 时,再删掉此前保留下来的 worktree(刚删的线程的 worktree 留给 `thread.delete` 的善后,不重复删)。
- **有运行或排队中的回合就整个拒绝。** 检查和派发在同一个同步段里,不会删到一半才被拒。
- **项目只打移除标记,不删行。** `listProjects` / `getProject` 把它当作不存在(不能再建线程、改设置);线程善后要用 `getProjectRecord` 照样找到仓库,清理检查点和 worktree。新写的"按项目找仓库"的善后代码也要用 `getProjectRecord`。
- **再添加同一目录就恢复,id 不变。** 项目设置在移除时清掉,恢复后是默认设置。
- **"无项目"不能移除。**

## "无项目"线程

- **"无项目"是服务端托管的 scratch 项目。** 固定 id(contracts 的 `SCRATCH_PROJECT_ID`),根目录在服务端数据目录下,不是 Git 仓库,所以没有 worktree 和检查点。客户端建线程前先调 `openScratchProject`,让服务端确保它存在。
- **每个线程一个独立子目录,惰性创建。** 子目录由 `decide` 算出、`ensureThreadCwd` 在 agent 或终端用它之前才建,所以只看看不发消息不留空目录。新的用到线程 cwd 的入口要先 `ensureThreadCwd`。
- **显示名要按界面语言翻译。** 用 `projectLabel()`,不要直接显示 `project.name`(库里存的是英文的占位名)。

## 新线程是草稿

- **新线程只存在于页面里,不落库。** 所有"新建线程"入口都只是导航到新线程页,发出第一条消息时才 `thread.create` + `message.dispatch`。没发消息就离开,不留线程、worktree 或 scratch 目录。不要再提前创建线程。
- **两条命令的 commandId 在重试时复用。** 线程建好、消息没发出去时,重试不会建出第二个线程。入口在 [`NewThreadView.tsx`](../../apps/web/src/new-thread/NewThreadView.tsx)。
- **首页对有写权限的连接直接跳到新线程页,但要等项目列表同步完。** 否则会先跳到"无项目"再换。默认项目的选择在 [`defaultTarget.ts`](../../apps/web/src/new-thread/defaultTarget.ts)。

## 标题

先用第一条消息的开头顶着,再异步换成模型起的标题。回合不等标题:生成标题的副作用排在开始回合之后。

### 谁的标题算数

- **用户定的标题优先。** 改名写 `titleRenamed`,之后不再自动起标题;改名会取消还没开始的生成,已经在跑的回来时对不上请求就作废。MCP 的 `create_thread` 明确给了标题、并行方案的各个线程,创建时就带 `titleRenamed`。用户点"重新生成标题"并成功换了标题,才去掉这个标记。
- **结果只在请求还是当前请求时写入。** 线程上记着当前生成的 `requestId`,改名、重新触发、删线程都让它过期;执行器在事务里用 `sink.writeIfThread` 再核对一次。新增写标题的路径要守同一个核对。
- **agent 自己起的标题只在首次生成期间顶上。** 不少 agent 会自己起标题,首次生成会先等它一会儿;它报的标题只是第一条消息开头的复述(`isProvisionalTitle`)就不认。用户改名之后、或用户手动重新生成时,agent 报的一律不认。
- **第一条消息信息量太低或首次生成失败时,第一轮结束后再起一次。** 这次带上用户消息和回复(`refineTitleAfterFirstRun`)。
- **失败保留第一条消息的开头。** worker 重试几次仍失败就记 `titleError`,界面提示,用户可以手动重新生成。

用户改的标题还会写回 agent 自己的会话记录,见 [adapters.md](./adapters.md)。

### 生成器

[`threadTitle.ts`](../../apps/server/src/threads/threadTitle.ts) 的 `createTitleGenerator`,同一套也用来写提交说明和 PR 描述(见 [git.md](./git.md))。

- **用线程自己的 agent,开一次性会话。** 不要求用户另配模型或密钥。会话的 cwd 是系统临时目录,不读项目上下文,也不留会话记录(ACP 关闭时删会话,pi 不带会话、工具和上下文文件)。
- **用便宜的模型。** 预设的 `AgentDef.titleModels` 按顺序用正则去匹配 agent 自己报的模型清单,命中第一个就用,都没有就用默认模型。实测 claude-agent-acp 的清单里有 `haiku`,codex-acp 的有 `gpt-6-luna`。
- **工具权限一律拒绝。** 没有拒绝选项就打断回合。整个过程有超时。
- **outbox 里标题生成单独一条通道。** 它不参与同线程副作用的串行,否则会挡住同线程的 interrupt;只限同线程一个、全局几个并发。它可重放,重启后重新生成。
- **测试默认不起标题。** `startCore` 不传 `titleGenerator` 就不自动起标题,免得测试碰外部命令。

## 收纳与置顶

- **收纳状态由服务端维护。** `Thread.settledAt` 只经 `thread.settle` / `thread.unsettle` 改,客户端按它分组,不自己推算。
- **有运行或排队中的回合时拒绝收纳;新消息会先自动取回。**
- **"最近活动"一律用 contracts 的 `threadActivityAt`。** `thread.updatedAt` 只在创建时写一次,不能拿来排序或判断活跃。侧栏排序和自动收纳共用 `threadActivityAt`。
- **取消收纳算一次活动。** 它记 `unsettledAt`,线程重新计时,不是永久豁免自动收纳。
- **自动收纳跳过置顶的、有活着的终端的线程。** 扫描在 [`autoSettle.ts`](../../apps/server/src/threads/autoSettle.ts),派发时带 `ifIdleBefore`,`decide` 再核对一次,免得扫描和新活动撞上。
- **收纳和置顶互斥。** 置顶已收纳的线程会同时取消收纳,手动收纳会取消置顶;万一两者都有,客户端按收纳算。

## 侧栏搜索与项目筛选

纯函数在 [`sidebarThreads.ts`](../../apps/web/src/sidebar/sidebarThreads.ts)。

- **搜索只过滤侧栏列表,纯前端。** 匹配标题、worktree 分支和项目显示名,不搜对话内容。
- **筛选的项目不在了就当作"全部项目",但存的值保留。** 项目被删或还没同步到时不清掉筛选,项目回来筛选也回来。

## 导出对话

- **导出是纯前端,读已同步的投影。** 入口在 [`threadMarkdown.ts`](../../apps/web/src/thread/threadMarkdown.ts)。长对话还有没加载的早期回合时,导出前先全部加载,否则会漏掉开头。
- **只导出用户消息和回复,口径和时间线收起时一致。** 思考、工具调用、压缩、系统提示不导出,附件写成占位行;正常结束的回合只留最后一条回复,被停止或失败的回合保留全部并注明。正文里没闭合的代码围栏会补上,免得吞掉后面的内容。
- **复制时把 Promise 交给 `ClipboardItem`。** 要先加载历史时内容是异步的,Safari 只有这样才认这次点击的用户激活。
