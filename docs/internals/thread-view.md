# 对话页

对话页把一个线程的投影渲染成时间线,外加目录、详情卡片、对话内查找、代码块和图片画廊。最重要的边界是长对话:客户端手里只有最近一段条目,页面上只挂着其中一段回合,任何"看整个对话"的功能都要自己处理没加载、没挂上的部分。

## 长对话加载

- **服务端快照只带最近一段条目。** [`loadThreadSnapshot`](../../apps/server/src/orchestration/projection.ts) 给客户端的快照里,runs、请求、检查点是全的,条目从末尾往前在 run 边界截断;进行中的 run 一定带上,开头不停在压缩 run 上(目录和时间线按用户消息分轮,开头孤零零的压缩条目没有着落)。更早的 run 只给摘要 `olderRuns`,其余条目按 run 分页取。服务端自己做决定用的是全量的 `loadProjection`,别把快照当成服务端状态。
- **客户端的 `turnItems` 里每个 run 要么完整,要么一条都没有。** 这是 [`threadStore.ts`](../../packages/client-runtime/src/threadStore.ts) 的不变式,时间线、目录、查找都靠它判断一个 run 能不能直接渲染。所以没加载的 run 的条目事件直接丢(加载时服务端给的是最新的);判断按 run id,不用 ordinal 游标,因为回退之后新 run 的条目 ordinal 可能比游标还小。分页结果回来时只并入当时仍未加载的 run,避开请求途中回退、新快照已经带上的竞态;请求了却一条没回来的 run 当作已经没有条目。要整个历史的(导出)用 `loadAllHistory`。
- **时间线只挂一段连续的 run。** [`timelineWindow.ts`](../../apps/web/src/thread/timelineWindow.ts) 的窗口记 run id 不记下标,末尾新增或回退删掉 run 之后窗口照样成立;顶边尽量停在用户消息开启的 run 上,轮次边界才完整。往上扩一批之前要记下第一个看得见的轮次、挂上后自己补回滚动位置:Safari 没有 scroll anchoring,不能指望浏览器。
- **跳到窗口外会脱离末尾。** 目录、查找跳到很远的回合时,窗口整段换成目标附近,这时 [`useFollowEnd`](../../apps/web/src/thread/useFollowEnd.ts) 处于 detached:画面底部不是对话末尾,滚到底也不能恢复跟随,要等"滚动到底部"或发出新消息换回末尾。因窗口变化新挂上的 run 不播进场动画,只有贴着末尾时才给末轮锚定的最小高度,分支起点行只在窗口从第一个 run 开始时出现。
- **看整个对话的功能要各自补上窗口外的部分。** 目录用 `olderRuns` 摘要,所以始终完整;查找同时问服务端(见下面"对话内查找");召回发过的消息遇到被截断的摘要要后台加载那个 run(见 [composer.md](./composer.md));图片画廊只含已挂载的图片。新加这类功能时先想清楚它对没挂上的回合怎么办。

## 渲染性能

- **流式输出时只有末轮重渲染。** 每轮是 memo 的 `TurnBlock`,行按值比较(`timelineRows.ts` 的 `sameRows`;`buildTimelineRows` 每次生成新的行对象,但没变的条目保持同一个引用)。所以时间线往下传的 context 值(`ActionsContext` 等)必须保持稳定,不能依赖 `items`,否则每个 token 都会让所有回合重渲染。
- **非末轮带 `content-visibility: auto`。** 它的 paint containment 会裁掉伸出轮次盒子的东西,所以 `.turn` 用 `--turn-bleed` 左右撑宽,往轮次外伸的装饰要落在这个范围里。往远处跳时中间的轮次只是估计高度,`jumpTo` 滚完还要量几帧校正。

## 时间线的行

- **行由纯函数推出。** [`timelineRows.ts`](../../apps/web/src/thread/timelineRows.ts) 的 `buildTimelineRows` 决定显示什么(进行中的"已工作"、末尾正在做的一项、连续思考和工具合成一组、结束后收进"工作了"),`Timeline.tsx` 只管渲染。改显示规则改这里并补测试,不要在组件里加条件。
- **收起规则有几处是为了不藏信息。** 失败、被停止、含 error 条目的回合不收起,方便看出出了什么事;回复之后失败的工具调用留着;回合中途插话前面最近的那条回复留着,插话才有上文。回合开始前写入的系统提示(恢复会话、交接、worktree 脚本失败等)ordinal 排在用户消息之后,要统一提到用户消息上面,不然会落在"已工作"下面。
- **用户展开任何东西都要放开贴底。** 调 `useFollowEnd` 的 `release`,否则被点开的行会被流式输出顶走;发出新消息时再重新跟随。
- **工具调用的详情不进事件日志。** 命令、输出、diff 可能很大,ingestor 截断、算好 diff 后存进 `tool_details` 表(和条目事件同一个事务),条目里只带"有详情"的标记,界面展开时才取,条目更新了就重取。截断和 diff 在 [`toolDetail.ts`](../../apps/server/src/provider/toolDetail.ts);ACP 侧从哪些字段取在 [`acpToolDetail.ts`](../../packages/provider-acp/src/server/acpToolDetail.ts)。适配器每次给的是当前的全部详情,不是增量。旧详情可以被存储清理清掉,界面要能显示"已清理"(见 [architecture.md](./architecture.md))。

## 目录

- **跳转走 `useFollowEnd` 的 `jumpTo`,不用 `scrollIntoView`。** `scrollIntoView` 会连带滚动 `overflow: hidden` 的祖先(`.thread`、`.thread-body`)。目标落在最后一屏时等同回到底部并恢复跟随;平滑滚动的头几帧还算"在底部",不能因此恢复跟随把滚动打断。
- **跳到没挂上的回合先切窗口再跳。** 目录条目带 `runId`,数据见 [`outline.ts`](../../apps/web/src/thread/outline.ts)。

## 对话详情卡片

- **纯逻辑文件叫 [`threadSummary.ts`](../../apps/web/src/thread/threadSummary.ts),别叫 `threadDetails.ts`。** 和组件 `ThreadDetails.tsx` 只差大小写时,macOS 上 `.module.css` 的类型会找不到。
- **卡片挤占内容的宽度和左侧目录藏起的断点要同步。** 左侧目录在 [`OutlineRail.module.css`](../../apps/web/src/thread/OutlineRail.module.css) 里按"内容列 + `DETAILS_INSET` + 滚动条"写死了容器查询宽度,改 `DETAILS_INSET` 要一起改。
- **ACP v1 没有子 agent 的标准字段。** 各家认法不同,集中在 [`acpSubagent.ts`](../../packages/provider-acp/src/server/acpSubagent.ts) 的 `MATCHERS`;认不出的照常平铺。子 agent 内部的调用不一定上线,有的 agent 只能看到派出卡片:
  - **Claude**(claude-agent-acp):派出和子调用都在 `_meta.claudeCode` 里(`toolName` 为 Agent / 旧版 Task 或 `subagent: true`,子调用带 `parentToolUseId`)。
  - **opencode**(opencode 2.5.1,2026-12 实测):派出调用没有 `_meta`,只能靠非标准字段 `name: "subagent"`(旧名 `task`)认;子会话里的工具调用转发在父会话上,`toolCallId` 是 `子会话:调用`,带 `_meta["opencode/child-session"]`,标题前面加了 `title: ` 前缀。前台子 agent 还没返回时拿不到子会话 id,只能按标题对上派出它的调用。
  - **Mistral Vibe**(vibe-acp 3.2.3 源码核对 + 实测):派出卡片是 kind="think" 的工具卡,`_meta.effect_kind` 为 `"subagent"`;子 agent 内部的调用完全不上 ACP 线(app-server 层就丢了),结论以主会话的回复回来,所以只有派出卡片。
  - **Factory Droid**(droid 0.233.0 实测):派出卡片没有 `_meta` 也没有 `name`,标题是工具名 `Task`,靠 `rawInput.subagent_type` 认;子 agent 内部的调用同样不上线。返回文本开头有 `session_id: …`,但没有通道消费子会话,不解析。
- **后台任务看进程树。** ACP v1 没有后台任务的标准信号,[`agentProcesses.ts`](../../apps/server/src/provider/agentProcesses.ts) 从 agent 进程的子孙里找,和 agent 是谁无关。agent 刚起来那一阵起的进程(Claude Code 的 CLI、MCP 服务器)当作 agent 自己的一部分;这是按启动时间猜的,MCP 服务器之后再起的子进程会被列出,自己 daemon 化(被 init 收养)的看不到,Windows 查不到进程树。停止只认眼下列得出的 pid,不接受任意 pid。
- **不在当前页的终端没有订阅输出流。** 卡片要显示它们的状态,得自己定期重读终端列表,不能等推送。

## 对话内查找

- **分数据侧和 DOM 侧两步。** 数据侧让含命中的收起内容展开(收起的回合、长用户消息、长代码块);DOM 侧([`findRanges.ts`](../../apps/web/src/thread/findRanges.ts))只在带 `data-find-text` 和 `data-find-item` 的文本块里按渲染出来的文字匹配,跳过图标、按钮、`aria-hidden`、`[data-find-ignore]`、公式。新增可查找的文本要给容器加这两个属性;新增会折叠的内容要读 `FindQueryContext`,有命中时展开。只搜消息,不搜思考和工具。
- **长对话的查找要问服务端,再和 DOM 的命中合并。** 服务端在原文里数(`searchThread`,匹配规则和网页端共用 [`@zulv/shared` 的 `textFind`](../../packages/shared/src/textFind.ts)),原文和渲染出来的文字不一样(Markdown 语法、公式),所以合并时([`findSlots.ts`](../../apps/web/src/thread/findSlots.ts))挂着的条目只认 DOM,没挂上的按服务端计数占位;选中占位时把那个 run 挂上,挂上后按 DOM 重新认。
- **高亮用 CSS Custom Highlight,不改 DOM。** 流式输出时按帧重新计数,当前命中按(条目, 第几个)认回来,不滚动。

## 代码块

- **语法配色映射到主题 token。** `.hljs-*` 映射到 `--syntax-*`(`theme/base.css`),不引 highlight.js 自带的主题 CSS,否则换主题不跟着变。
- **语言图标保留品牌原色。** Devicon 的官方彩色 SVG 原样当背景图,不跟主题、不重新着色;只有官方标本身无色的标 `mono`,当遮罩跟文字色走。[`languageIcons.test.ts`](../../apps/web/src/icons/languageIcons.test.ts) 核对每个 slug 都有 svg、没有多余的 svg、"SVG 里没写颜色"和"标了 mono"是同一批。图标的许可见 [`assets/languages/README.md`](../../apps/web/src/assets/languages/README.md)。

## 图片画廊

- **图片先在 DOM 外解码再上屏。** 大图直接插进页面会在主线程上解码,流式输出时卡顿明显,所以 [`useDecodedImage.ts`](../../apps/web/src/gallery/useDecodedImage.ts) 先 `decode()`,就绪后才换成真 `<img>`。
- **画廊按页面顺序收集同一 scope 里已挂载的图片。** 长对话窗口外和还没取回的附件不在内。
- **复制和下载只对 data URL 开放。** 远程图片跨域会污染画布,`download` 属性也不生效,所以远程图片只给"打开原图"([`imageActions.ts`](../../apps/web/src/gallery/imageActions.ts))。附件本来就以 data URL 取回(见 [composer.md](./composer.md))。
