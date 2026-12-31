# 测试

测试分三层:纯逻辑的单元测试,起一个内存里的服务端、接上不花钱的假 agent 的集成测试,以及跑真 agent、真花额度的实测脚本(probe)。前两层进 `vp test`;probe 只在接入或核对某个 agent 的行为时手动跑,结论写进对应区域的文档,再由假 agent 复现成测试。

## 组织

- **测试和被测文件放同一目录。** `foo.ts` 的测试是旁边的 `foo.test.ts`。跨好几个模块、要起整个服务端的集成测试放 [`apps/server/test`](../../apps/server/test),假 agent 和测试工具也在那里。
- **怎么跑。** 根上的 `vp run test` 逐个包跑各自的 `vp test run`;只跑一个文件时在包目录里 `vp test run <路径>`。
- **网页的组件测试在 Node 里跑,没有 DOM。** 用 `react-dom/server` 的 `renderToStaticMarkup` 渲染,要用的浏览器全局(`localStorage` 之类)在 `vi.hoisted` 里自己补。要测交互的逻辑先拆成纯函数再测。

## 服务端集成测试

- **用真的编排和真的适配器,只把 agent 换成假的。** 典型写法是 `startCore({ dbPath: ":memory:", agents: singleAgent(fakeAgentAdapter(...)) })`,再用 `core.sink.dispatch` 发命令、`waitForProjection` 等投影满足条件([`helpers.ts`](../../apps/server/test/helpers.ts))。`fakeAgentAdapter` / `fakePiAdapter` 是生产用的 `createAcpAdapter` / `createPiAdapter`,假 agent 是 `process.execPath` 直接跑的 TS 子进程,所以线协议、进程管理、摄取都走的是真代码。
- **等状态靠事件,不轮询。** `waitForProjection` 由总线事件驱动,超时只是让失败的测试报错而不是挂住。别用 `sleep` 等结果。
- **可选子系统默认关着。** `startCore` 不传就没有起标题、Provider 健康检查、防睡眠、存储统计,测试不会多出子进程,也不碰外部命令。要测哪个就显式传哪个。
- **RPC 层的测试另起 WebSocket 服务。** `startWsServer` 加 [`wsClient.ts`](../../apps/server/test/wsClient.ts) 的 `TestClient`,权限范围、订阅续传这些在这一层测。客户端的 reducer 和服务端投影是否一致、断线重连有没有丢或重复,在 [`clientRuntime.test.ts`](../../apps/server/test/clientRuntime.test.ts) 里用真的 `client-runtime` 测。

## e2e:起真的服务端进程

[`e2e.test.ts`](../../apps/server/test/e2e.test.ts) 用 `bin.ts` 起真的服务端(临时 `ZULV_HOME`、空闲端口),测端口冲突、优雅退出、`kill -9` 后恢复这类只有真进程才有的行为。

- **要数 agent 子进程,所以关掉会额外起进程的功能。** e2e 用 `pgrep -P` 数服务端的子进程,检查退出后没留下 agent。后台健康检查、起标题、防睡眠(`caffeinate`)都会多出子进程,所以设 `ZULV_AGENT_HEALTH=0`、`ZULV_AUTO_TITLE=0`、`ZULV_KEEP_AWAKE=0`。新加一个启动时会起子进程的功能,要给它同样的开关并在 e2e 里关掉。
- **e2e 要显式打开 demo agent。** 它不带 `--dev` 起服务端,渠道是 prod,不设 `ZULV_DEMO_AGENT=1` 就没有 demo。

## 假 agent

[`fake-agent.ts`](../../apps/server/test/fake-agent.ts) 是不花钱的 ACP agent,[`fake-pi.ts`](../../apps/server/test/fake-pi.ts) 是不花钱的 `pi --mode rpc`。场景由提示词里的关键字触发,模拟某个 agent 的特定行为用命令行参数打开。两个文件开头的注释就是场景和参数的清单,改了行为就改那里,别处不再抄。

- **假 agent 复现的是实测到的线格式,不是猜的。** 模拟某个 agent 的参数要在注释里写明它照的是哪个 agent 的哪个版本("模拟 kiro-cli 3.14.0 实测")。没实测过的 agent,不要先在假 agent 里编一个形状再按它写解析。
- **模拟某个 agent 的参数要在 `fakeAgentAdapter` 里配上对应的适配器选项。** 生产里这些选项由 Provider 注册表按预设打开([providers.md](./providers.md));测试里没有注册表,由 `helpers.ts` 的 `fakeAgentAdapter` 按参数映射。只加参数不加映射,适配器不会按那个 agent 的口径解析,测试测的就不是生产路径。

## demo agent

dev 渠道(`--dev` 起的服务端、从源码跑的桌面版)里有一个叫 demo 的 Provider,它就是 `fake-agent.ts` 带上几个参数:有两个演示模型(可选思考强度、上下文大小和速度档),报用量,不能自己压缩,用来演示 zulv 的兜底压缩;提示词带 `showcase` 会演示一段完整的时间线。打包版里没有这个文件,所以也没有 demo;`ZULV_DEMO_AGENT=1/0` 强制开关。默认 Provider 和任何功能都不能指望它存在。

## 回放

[`replayAgent.ts`](../../apps/server/test/replayAgent.ts) 的 `createReplayTransport` 把录下来的真实 ACP 帧当成 agent,经适配器的 `connect` 接进生产的 `createAcpAdapter`。手写的协议帧是在猜对方的线上行为,录制的才是事实;当一个用例取决于真实 agent 的帧顺序、字段或它主动发来的请求时用回放。

- **录制格式是每行一个 `{direction, line}`。** 正是 `AcpConnection.onRawMessage` 报出来的形状,录的时候挂上它逐行写下即可。probe 脚本的日志是另一种格式(带序号、时间、场景),不能直接当回放夹具。
- **回放只改写对我方请求的响应 id。** agent 主动发的请求和通知原样回放,`session/prompt` 从录制里第一条更新开始播,所以一份录制对应一段固定的对话流程,测试发的请求要和录制时一致。

## 实测 probe

`apps/server/scripts/*-probe.ts` 跑真 agent,用来回答"对方到底发了什么"。用 `vpx apps/server/scripts/<名字>-probe.ts` 运行。

- **会花额度,要真账号。** probe 跑的是真回合(提示词都极短),消耗登录账号的额度或 credits;要求本机已装、已登录。凭据由 agent 自己读,probe 不碰密钥,日志里 `sk-` 形状的一律打码;权限请求一律自动"允许本次"并记下来。`upgrade-probe.ts` 会真的升级本机装的包,`plugin-probe.ts` 用临时的 zulv 数据目录驱动本机已登录的 agent。
- **默认驱动的是 PATH 上的命令。** 各 probe 文件头写了默认命令(`kiro-cli acp`、`qodercli --acp`、`deepseek-acp`、`grok agent stdio` 等),`--` 之后可以换成别的命令或版本。结论里写清楚实测的版本。
- **probe 的握手是抄的生产握手。** `clientCapabilities` 声明了什么会改变 agent 发什么(声明了才收到 `compaction_update`、终端卡片、子会话等),而 probe 里那份是从 `acpAdapter.ts` 的 `initialize` 手抄的,容易和生产不同步。改了适配器的能力声明后再跑 probe,先对一遍 probe 里的那份。
- **能当场回放的就当场回放。** 一些 probe 直接 import 生产的解析函数,对刚收到的真实响应跑一遍,当场确认解析结果对不对。

`acp-smoke.ts`(默认驱动假 agent,`--` 后接真 agent 的命令)和 `provider-smoke.ts`(经注册表直接驱动适配器、打印 `AdapterEvent`,不经数据库和界面,默认 demo)用来手动看一个回合的原始输出,不针对某个 agent 的口径。

## 接入新 agent 行为的流程

1. 写或扩一个 probe,在真 agent 上跑一遍,录下线格式。没账号、没额度核对不了的,在文档里写明"没核对、别开",不要猜。
2. 把结论写成关于对方的事实,带版本和日期,放进对应区域的文档(用量口径进 [usage.md](./usage.md),协议差异进 [adapters.md](./adapters.md),依此类推)。
3. 在假 agent 里加一个参数复现这个形状(注释写明照的版本),在 `fakeAgentAdapter` 里配上对应的适配器选项。
4. 对着假 agent 写集成测试。需要真实帧顺序的,录一份回放夹具。
