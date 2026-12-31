# 输入框

输入框管 `/` 命令、`@` 引用、召回发过的消息和附件。共同的边界是:输入框只产出文字和附件,发出去的都是普通消息;命令、引用怎么解释由 agent(或线程页)决定,输入框不替它们执行。

## `/` 命令和 `@` 引用

- **两者共用一套触发机制。** [`composerTrigger.ts`](../../apps/web/src/composer/composerTrigger.ts) 判断光标前、从上一个空白到光标的那个词是否以 `/` 或 `@` 开头,草稿任何位置都算;`/` 之后还有斜杠的是路径(`/usr/bin`),不算命令。[`useComposerTrigger.ts`](../../apps/web/src/composer/useComposerTrigger.ts) 管什么时候弹出:只有改字会弹出,只移动光标只会收起,Esc 收起之后同一个词(种类和位置相同)里接着打字不再弹,失焦收起。新增别的触发符号走同一套,不要另起一个监听。
- **选中一项只改文字,不直接发出。** 命令和引用都只是把触发词换成文字(吞掉后面紧跟的一个空格,免得留两个),用户写完再发;发出去的就是普通文字。zulv 自己的 `/compact` 也是这样,由线程页在发送时解析。
- **agent 的命令只在消息开头列出。** agent 只认开头的命令;zulv 自己的命令按各自规则出现。界面只在触发词位于开头时才去取 agent 的命令。
- **命令列表先问开着的会话,再看缓存,最后开临时会话读。** 入口是 [`core.ts`](../../apps/server/src/core.ts) 的 `listSlashCommands`,缓存在 `provider/slashCommands.ts`。临时会话会在项目目录里起 agent 进程,所以 RPC `listSlashCommands` 是 write 权限;同一个 (agent, 项目) 同时只读一次,读不出来退回上次的。
- **`@` 引用只给路径文字。** 选中后插入的是相对路径(规则在 [`fileMentions.ts`](../../apps/web/src/composer/fileMentions.ts)),agent 收到这段文字自己去读;不发 ACP 的 `resource_link`,也不把文件内容塞进消息。搜索在线程的 cwd 里做(worktree 还没建好时退回项目目录,内容和起点一样),入口是 [`fileSearch.ts`](../../apps/server/src/workspace/fileSearch.ts);同一份索引也给源代码管理的文件区用(见 [panels.md](./panels.md))。

agent 侧的实测结论:

- **Claude**(claude-agent-acp):`goal` 命令实际要参数,但被报成不收参数,`acpCommands.ts` 的 `UNDERREPORTED_INPUT` 给它补了参数提示。
- **ACP 通用**:命令列表靠 `session/new` 之后的 `available_commands_update` 推送,不是请求的返回值,临时会话读命令要等它一下。
- **pi**:扩展命令会当场把 prompt 处理掉(响应里 `disposition: "handled"`,不开始新一轮),适配器据此直接结束回合,不要等回合事件。

## 召回发过的消息

- **只在"正在翻"的状态下接管 ↑↓。** 空框按 ↑ 进入;之后草稿必须和召回的那条一字不差、没有选区、光标在全文末尾或开头,↑↓ 才归历史管。用户改了字或把光标挪到中间,↑↓ 就照常移动光标。判断在 `Composer.tsx` 的 `onHistoryKey`,步进逻辑是 [`promptHistory.ts`](../../apps/web/src/composer/promptHistory.ts)。
- **召回后只收起触发抽屉,不重新判断触发词。** 召回的消息可能以 `/xxx`、`@xxx` 开头,重新判断会弹出抽屉,下一次 ↑ 就被抽屉截走了。
- **历史要覆盖没加载的回合。** 只翻当前对话的用户消息(含排队中的)。长对话里早期回合只有摘要(见 [thread-view.md](./thread-view.md)),摘要正文到了截断上限的可能不完整,不能拿来召回:进入历史时后台加载那个 run,没加载回来先跳过。

## 附件

- **附件分两种,按 `mimeType` 区分,不加字段。** 判断只看 contracts 的 [`isInlineImage`](../../packages/contracts/src/ade.ts)。常见位图(PNG / JPEG / GIF / WebP)是图片,整张随 prompt 发;其它一切(包括 SVG、HEIC 这类图片)是文件,本体留在服务端,只在用户消息末尾追加一段 `Attached files (read them with your tools):` 和绝对路径,agent 用自己的工具读(`withAttachedFiles`,在 [`attachments.ts`](../../apps/server/src/threads/attachments.ts))。插话同样追加;交接历史里写成 `[file: 路径]`。
- **文件只给路径的理由。** 这样适配器接口不用改,任何能读文件的 agent 都能收,也不受模型是否收图片的限制;文件可能有几十 MB,不经 WebSocket 传本体,`getAttachment` 对文件返回空。代价是 agent 必须能读到服务端数据目录里的这个路径(见下面的已知未知)。
- **文件落盘保留原文件名和扩展名。** agent 靠扩展名认类型,Claude 的 Read 工具靠它认 PDF。文件名要清洗(只留最后一段、去控制字符、换掉 Windows 不认的字符、按字节截断)。
- **数量和大小的上限在 contracts 里,两边共用。** 服务端 `decide` 校验总数和图片数,上传时校验单个大小。图片和文件的单个上限不同:图片要整张放进 prompt。
- **上传分块,类型按文件头认。** WebSocket 单帧有上限,所以 `uploadAttachment` 是分块的;声明成图片的在落盘前按文件头校验真实类型,不信客户端给的 `mimeType`。
- **附件第一次随消息发出时才归属线程。** 归属在 `sink` 的同一个事务里记下,之后别的线程不能引用它;换线程发用 `cloneAttachment` 在服务端复制。一直没发出的上传由 `sweepOrphans` 定期清掉。
- **图片以 data URL 取回。** 页面的 CSP 不放行 `blob:`。
- **只有 agent 自己说不收图片才拦。** 门控是三态的(`imageInputOf`):只有 agent 自己上报了输入模态且不含 image 才拒绝,模型库的估算不算,免得估错了把用户挡住;只有带图片时才检查,文件不受影响。网页端的 `imagesBlocked` 用同一规则。
- **ACP 只在 agent 声明了 `promptCapabilities.image` 时发 image 块。** 没声明时带图片的回合直接失败,不静默丢图。
- **交接时历史里的图片也带上。** 换 agent 或新会话做文字交接时,错过的回合里最近的几张图片随这条消息一起发,前提是会话收图片、模型没被 agent 确认不收;否则只在文字里写 `[image: 名字]`。
- **agent 回传的图片存成附件。** ACP 的 `agent_message_chunk` 里的 image 块由 ingestor 存成这个线程的附件,在时间线上是一条没有文字、带附件的助手消息;认不出类型的丢掉并 warn。

已知未知(都没实测,别猜):

- 各 agent 读工作目录之外的路径(附件在服务端数据目录里)会不会弹权限请求。
- codex 的沙箱能不能读到这个路径。
- 机器上没有 `pdftotext` 时,agent 怎么读 PDF 附件。
- ACP 的 `resource` / `resource_link` 内容块没用过,不知道各 agent 接得怎样。
