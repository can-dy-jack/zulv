# 架构

执行都在服务端(`apps/server`)那台电脑上:agent 进程、终端、git、项目文件和数据库都归它。网页和桌面版只是客户端,经带令牌的 WebSocket RPC 控制服务端,不能拿自己的文件系统、凭据或机器状态顶替服务端的。桌面版自带一个服务端,但它的页面守同一条边界。

## 分层与所有权

- **服务端拥有执行。** 入口 [`main.ts`](../../apps/server/src/main.ts) 定数据目录、端口、可选子系统,[`core.ts`](../../apps/server/src/core.ts) 把各部分组装起来。桌面壳只是把服务端当子进程拉起,再打开它打印的带 owner token 的地址;页面没有 preload,只经同源 WebSocket 和服务端说话。服务端请壳做的事(清缓存)走拉起时带的 IPC 通道(`@zulv/shared/desktopIpc`)。
- **agent 经 zulv 的 MCP 反向调用。** 开会话时服务端给每个线程签一个进程内的令牌和一份指向自己 `/mcp` 的配置([`mcp.ts`](../../apps/server/src/api/mcp.ts))。agent 的令牌只有 `read`、只能看自己的项目,会话关掉、线程删除或服务端重启就作废;能建线程、发消息的 `write` 工具只给配对出来的外部客户端。
- **`packages/contracts` 是线上边界。** 命令、事件、投影、RPC 帧都是这里的 effect Schema,服务端和各客户端各自发版,只靠它对话。投影和保留的事件存进库时也用这些 Schema 解码,所以改契约同时影响库里的旧数据:新字段要可选(`optionalKey`)或有默认值,已有字段不能收紧。
- **Provider 的差异封在适配器后面。** 上层只认 [`adapter.ts`](../../packages/provider-core/src/server/adapter.ts) 的 `ProviderAdapter` 和它声明的能力。ACP 协议的 agent 走 `provider-acp`,pi 走 `provider-pi` 的原生 RPC。按预设给适配器开哪些选项在 Provider 注册表里定([providers.md](./providers.md)),编排、摄取和界面都不按 Provider 名字分支。各 agent 的协议差异见 [adapters.md](./adapters.md)。
- **客户端在本地折叠事件。** `packages/client-runtime` 的 reducer 把订阅收到的事件折成和服务端一样的投影。新增或改事件要同时改服务端的 `applyEvent`(`orchestration/projection.ts`)和 reducer;[`clientRuntime.test.ts`](../../apps/server/test/clientRuntime.test.ts) 核对两边逐个事件折出来的结果一致。

## 编排主线

线程状态的变化都走 命令 → 事件 → 投影 → 副作用 这一条线,代码在 `apps/server/src/orchestration`。

- **决策里不做 I/O。** [`decide.ts`](../../apps/server/src/orchestration/decide.ts) 是纯函数:输入当前投影、命令和 sink 事先备好的上下文(项目、附件核对结果、agent 是否开着),输出事件、要入队的副作用,或拒绝。它要知道的外部事实由 sink 在调用前查好传进去,不在里面读库、读文件。
- **事件、投影、回执、outbox 在同一个事务里写。** [`sink.ts`](../../apps/server/src/orchestration/sink.ts) 的 `dispatch` 在一个 `BEGIN IMMEDIATE` 事务里读投影、决策、追加事件、应用到投影、写命令回执、写 outbox。`node:sqlite` 是同步 API,事务里放不进进程、网络、git 这类异步操作;分支线程时复制附件本体是在事务里做的本地同步拷贝。总线发布和唤醒 worker 都在提交之后。
- **命令幂等。** 回执按 `commandId` 记;同一个 id 再来一次直接返回上次的结果,客户端断线重发不会做两遍。命令被接受只代表意图已落库,不代表 agent 回合、检查点这些副作用做完了。
- **副作用在提交后执行,结果直接写成事件。** [`worker.ts`](../../apps/server/src/orchestration/worker.ts) 认领 outbox 里的副作用交给 `executors.ts`。同一线程的副作用串行;起标题要等一个 agent 进程,单独一条通道,免得挡住同线程的打断。执行器必须发出去就返回(开始回合不等回合结束),否则同线程后面的打断和审批回答永远认领不到。执行结果和 agent 事件(`provider/ingestor.ts`)不再走命令,而是用 sink 的 `writeIfRunActive` / `writeIfThread` 写:在事务里重读最新的 run 或线程,已经结束或删掉就丢弃,用来挡迟到的结果。
- **重启时对账,不重放依赖死进程的副作用。** [`outbox.ts`](../../apps/server/src/orchestration/outbox.ts) 把副作用分成两类:依赖已死 agent 进程的(开始回合、打断、回答审批等)作废,能安全重做的(检查点、清理、起标题等)放回队列;没结束的 run 标成已中断。新增副作用类型要归进其中一类:两边都不在的,崩溃时如果正在执行,重启后会一直停在 running,同线程后面的副作用全被它挡住。
- **事件表只是续传窗口,投影才是事实。** `pruneEvents` 只留最近一段事件,投影没法从事件重建。订阅时游标早于窗口的客户端拿快照,不拿增量。

## RPC 权限

[`rpc.ts`](../../packages/contracts/src/rpc.ts) 的 `Scope` 有四种。owner token 有全部权限;别的设备经配对拿到带范围的会话。每个方法要的权限写在 [`ws.ts`](../../apps/server/src/api/ws.ts) 的 `REQUIRED_SCOPE`,新增方法时 TypeScript 会要求写明,旁边一句注释写理由。[`access.test.ts`](../../apps/server/test/access.test.ts) 守着各范围的边界。

- **`read`:看对话本来就能看到的东西,不改 zulv 和仓库的状态。** 订阅线程和侧栏、diff、git 状态和历史、用量统计、附件。git 看得见的内容(diff、blame)算 read;被 `.gitignore` 的文件(`.env`)不算。
- **`write`:能让 agent 在这台电脑上执行命令。** 发消息、回答审批本身就等于执行任意命令,所以和它同级的都给 write:改仓库(暂存、提交、合并、删 worktree)、用服务端的 git / gh 凭据联网、为线程开一次性 agent 会话(生成提交说明、斜杠命令列表)、读工作目录里的任意文件或列文件名、当浏览器宿主、开端口转发、在服务端电脑上开编辑器。
- **`terminal`:直接给一个 shell。** 开终端、输入、订阅输出,以及"在终端中继续"。
- **`admin`:管这台服务端本身。** 项目的增删改、浏览服务端目录结构(`listDirectory`)、设备配对和会话吊销、Provider 的安装 / 登录 / 环境变量(里面常有密钥)、插件(装插件等于在服务端装软件,连列表也是 admin,里面有它会执行的命令)、服务端设置、存储清理和备份(备份里是全部对话)。

新 RPC 先问它最坏能做到什么:只读对话级数据给 read;能让 agent 或服务端的凭据做事、或暴露对话之外的文件内容,给 write;影响所有项目、暴露服务端目录或密钥、装东西,给 admin(删一个 worktree 是 write,批量清理所有项目的 worktree 是 admin)。拿不准就往高给。

## 数据目录与表结构

- **数据目录只有一个根。** 默认 `~/.zulv`,`ZULV_HOME` 可改;数据库、worktree、附件、插件、账号目录、工具安装、缓存都在 `main.ts` 里从这个根派生。新增数据目录要在存储报告([`storage.ts`](../../apps/server/src/storage/storage.ts))里登记,否则会被算进"其他"。
- **表结构只做加法,打开库时就地补齐。** [`db.ts`](../../apps/server/src/persistence/db.ts) 的 `openDatabase` 每次启动跑 `CREATE TABLE IF NOT EXISTS`,再按 `PRAGMA table_info` 检查缺的列、`ALTER TABLE ADD COLUMN` 补上;各功能组自己的表(用量、提示词、插件)在各自的 `ensure*Schema` 里同样处理。没有迁移号,每步都要幂等、能在任何旧库上重跑。旧数据要换含义的(回填游标、白名单改黑名单)在同一处一次性做,用列是否存在或 `meta` 里的标记判断做没做过。确实要改主键时在一个事务里建新表、搬数据、删旧表(`usage/schema.ts` 的 `migrateSingleModelRows`)。
- **只属于服务端自己的环境变量启动时读掉、从 `process.env` 删掉。** `main.ts` 的 `SELF_ENV`(数据目录、端口、日志目录、渠道等)读成快照后删除。否则 agent 和终端会继承它们:在 zulv 的终端里再起一个 zulv(比如开发版),它就拿到宿主的数据目录和端口,两个服务端写同一个 SQLite。新增这类变量要加进 `SELF_ENV`。渠道本身见 [desktop.md](./desktop.md)。

## 存储清理与备份

- **只清能重新生成或没人用的。** 存储页([`storage.ts`](../../apps/server/src/storage/storage.ts))清的是压缩数据库(有回合在跑时拒绝)、旧的数据库副本、没有 Provider 指着的工具安装和旧版本(在用的、正在装的、刚动过的不动)、滚动出去的日志、桌面版缓存这一类。worktree、账号目录、附件、会话记录里有用户的东西,只展示不清。
- **桌面版缓存由壳来清。** 服务端只量 userData 的大小(`ZULV_DESKTOP_DATA_DIR`,在 `SELF_ENV` 里),清缓存经 IPC 请主进程做,只清缓存和 Service Worker,保留 Cookie 和网站数据。
- **清理旧对话只清工具详情。** 把 `tool_details` 换成"已清理"标记,正文不动,读工具详情的地方要认这个标记。
- **备份剔除密钥和换台机器就不对的状态。** [`backup.ts`](../../apps/server/src/storage/backup.ts) 导出的是 `VACUUM INTO` 的副本经 `scrub` 处理后加附件。`scrub` 删掉令牌、配对设备、Provider 环境变量、插件里用户补的密钥,也删掉待执行的副作用、agent 原生会话,并把排队中的消息取消(不能一恢复就自己发出去)。**新增存密钥、或和这台机器 / 这一刻绑定的表或列,要同步 `scrub`**;恢复时要保留本机那份的(令牌、设备、密钥),同步 `carryCredentials`。
- **恢复在下次启动、打开数据库之前换库。** 运行中的服务端开着库,所以 `stageRestore` 只是核对后解到暂存目录,`main.ts` 在 `openDatabase` 之前 `applyPendingRestore`:原库改名留着,附件只增不删,别的进程还开着库就不换。
- **两个版本号各管一件事。** 库结构出现 `openDatabase` 补不齐的不兼容改动要改 `db.ts` 的 `SCHEMA_VERSION`,恢复时版本不同的备份会被拒绝;加列这类加法不用改,旧备份恢复后照常被补齐。`openDatabase` 写版本号用的是 `INSERT OR IGNORE`,只对新库生效,真要改版本号还得同时把已有库的 `meta.schema_version` 升上去,否则升级后的库导出的备份恢复不了。备份包本身的布局(清单、文件位置)变了改 `backup.ts` 的 `FORMAT_VERSION`。

## 防睡眠

- **放在服务端而不是 Electron。** 命令行起的服务端(网页版、远程)也要管。实现在 [`keepAwake.ts`](../../apps/server/src/workspace/keepAwake.ts),由服务端设置开关。
- **只阻止闲置睡眠。** macOS 用 `caffeinate -i -w <服务端 pid>`,Windows 用隐藏的 PowerShell 调 `SetThreadExecutionState`,都只拦闲置睡眠,屏幕照常熄灭锁屏;服务端死了它们跟着退出,不会留下一直不让睡的进程。Linux 没做。合盖、手动睡眠管不了,界面文案别承诺"一定不睡"。
- **等审批的回合有时限。** 没人理的审批不该让机器整夜不睡,所以只在进入等待后的一段时间内保持;最后一个回合结束后再等一会才放开,连着发消息时不反复开关。
- **测试里默认不管。** `startCore` 不传 `keepAwake` 就不起外部命令;起真服务端的 e2e 用 `ZULV_KEEP_AWAKE=0` 关掉,见 [testing.md](./testing.md)。

## 日志

- **只写本地文件,不联网、不上报。** [`fileLog.ts`](../../packages/shared/src/node/fileLog.ts) 同步追加、按大小滚动;`teeConsole` 让现有的 `console.*` 照常输出并抄进文件,`logCrashes` 只旁听未捕获异常和退出码,不改变崩溃行为。打包后的桌面版没有终端,出问题只能看这个文件。
- **写在哪。** 服务端写数据目录下的 `logs/server.log`;桌面壳写系统日志目录,并把 `ZULV_LOG_DIR` 指到同一处让服务端也写那里。服务端的输出不再抄进壳的日志。
- **新增要记的东西直接用 `console.error` / `console.warn`。** 别另起一套 logger。写文件前一律过 `redact`(抹掉 `#token=`、`#pair=`、`Bearer …`,服务端启动时会打印带 owner token 的地址),但它只认这几种形状:令牌、凭据、用户消息正文不要写进日志。

## 代码组织

`packages/` 下各包:

- **`contracts`**:线上边界,命令、事件、投影、RPC 的 Schema 和共用的纯函数。
- **`client-runtime`**:客户端共用的连接(重连、游标续传、未确认命令按原 id 重发)和状态(事件 reducer、侧栏、终端会话)。
- **`notifications`**:客户端从侧栏流里判断何时发系统通知,以及偏好和提示音。
- **`provider-core`**:适配器接口和能力声明,以及起 agent 进程的共用件(命令解析、进程组、一次性执行)。
- **`provider-acp`** / **`provider-pi`**:ACP 适配器和 JSON-RPC 连接;pi 的原生 RPC 适配器和给 pi 接 MCP 的扩展。
- **`models`**:模型库的纯逻辑(上游数据转换、快照),见 [models.md](./models.md)。
- **`usage`**:用量汇总和查价的纯逻辑,`server/` 下是各 Provider 的额度探测,见 [usage.md](./usage.md)、[quotas.md](./quotas.md)。
- **`plugins`**:插件清单、MCP、hooks、技能的校验和各 agent 的 hook 桥接格式,纯逻辑,见 [plugins.md](./plugins.md)。
- **`shared`**:前后端和桌面壳共用的小工具;`node/` 下只能在 Node 里用(env 文件、文件日志、孤儿进程检测)。

服务端 `apps/server/src` 按功能分组,新文件放进最贴近的组,别堆在根上。根上只留入口 `bin.ts`、`main.ts`,组装 `core.ts`,和到处都用的 `messages.ts`(给 MCP 和不认识 key 的客户端的英文兜底文案)、`errors.ts`。测试和被测文件放同一目录。

- `persistence/`:数据库和服务端设置。
- `orchestration/`:命令 → 事件 → 投影 → 副作用这条主线。
- `agents/`:Provider 注册表、安装、登录、健康检查、版本、模型能力补全、ACP Registry、额度探测的注册。
- `models/`:模型库的服务端入口(价格和能力的唯一来源)。
- `provider/`:跑起来的 agent 会话、事件摄取、上下文交接、agent 启动的进程。
- `threads/`:线程级功能(标题、自动收纳、附件、搜索)。
- `workspace/`:文件系统、git 和 pty(项目、worktree、检查点、终端、编辑器、防睡眠)。git 调用的约定见 [git.md](./git.md)。
- `usage/`:用量、点数、用时的记录和查询。
- `plugins/`:插件的安装、存放、校验和投递。
- `prompts/`:提示词库的存储。
- `specs/`:列出工作目录里的 Kiro spec 文件(通常被 gitignore,`git ls-files` 拿不到)。
- `storage/`:存储占用、清理、备份与恢复。
- `api/`:对外接口(WebSocket RPC、MCP、订阅、令牌鉴权、Origin、监听地址)。
- `browser/`:内置浏览器的服务端部分(端口发现、宿主路由、agent 的 `browser_*` 工具、网页版的端口转发)。
