# zulv Monorepo 架构

本文档记录 zulv 的 monorepo 结构、分层规则与演进路线,供后续开发参考。结构参考了 `/Users/chenkeheng/github-repo/Dispatch`(T3 Code 的 fork,下称 Dispatch)的做法,并按 zulv 当前体量做了裁剪。

zulv 定位:面向 pi / omp / opencode / fx 等 coding agent 的控制面(Agent Control Plane / ADE)。

## 1. Dispatch 技术架构分析(参考对象)

### 1.1 技术栈

| 层面      | 选型                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------- |
| 工具链    | Vite+ (`vp`):包管理 / 任务编排 / lint(Oxlint)/ fmt(Oxfmt)/ test(Vitest);pnpm workspace + catalog  |
| 语言      | TypeScript(ESM,`erasableSyntaxOnly`,直接 `node file.ts` 运行),少量 Rust / Swift / Kotlin 原生模块 |
| 后端      | Node WebSocket server,基于 Effect 4(Layer / Service / Schema),SQLite 持久化                       |
| Web       | React + Vite + TanStack Router,Tailwind                                                           |
| Desktop   | Electron 44,内置 server,renderer 复用 web                                                         |
| Mobile    | Expo / React Native(iOS / Android),`apps/mobile/modules/*` 为本地 native module                   |
| Marketing | Astro                                                                                             |
| 云端      | `infra/relay`(Cloudflare + Alchemy,T3 Connect 隧道/中继)、`infra/task-cache`(远程任务缓存)        |
| 质量      | knip(死代码)、oxlint 自定义插件、evals(针对模型可见文本的评测)、scenarios(真实应用场景证明)       |

### 1.2 顶层目录

```
apps/       可运行/可发布的产品面:server web desktop mobile marketing
packages/   39 个内部包(contracts / shared / client-runtime / provider-* / source-control-* / secret-provider-* / ssh / tailscale / effect-acp ...)
native/     原生代码(Rust/Swift/C):resource-monitor、apple-speech、libghostty-vt 等
infra/      云端基础设施:relay、task-cache
evals/      模型行为评测
scripts/    仓库级脚本(dev-runner、打包、发布、i18n、mobile 辅助),本身是 workspace 包
docs/       internals(架构决策)/ operations(运维手册)/ user(用户文档)
patches/    pnpm patchedDependencies
.github/    CI / 发布 / 预览工作流
```

规模参考(ts/tsx 文件数):server ≈1650、web ≈2200、mobile ≈1650、client-runtime ≈470、shared ≈300、contracts ≈115。

### 1.3 核心架构原则(docs/internals/01_architecture.md)

1. **执行归环境所有**:server 拥有 provider 进程、终端、Git、checkpoint、持久状态;web / desktop / mobile 只通过带认证的 RPC 控制它,远程客户端不得用自己的文件系统或凭据替代。
2. **契约是唯一的线上边界**:`contracts` 用 Effect Schema 描述 wire 类型,不含重运行时逻辑。
3. **客户端共享运行时**:`client-runtime` 承载连接管理与领域状态,web / mobile / desktop 只提供平台服务与 UI,避免重连、多环境行为分叉。
4. **Provider 在 adapter 边界之后**:协议、账号、权限、能力差异都封在 `provider-*`;编排层与客户端只读 capability,不读 provider 名称。
5. **事件溯源编排**:`Orchestrator`(纯决策,无 I/O)→ `EventSink`(同一事务提交事件/投影/回执/outbox)→ `EffectWorker`(提交后执行副作用,结果回灌为命令)。
6. **Desktop 进程隔离**:原生模块不进入 Electron main 启动路径。

### 1.4 包分层(依赖只向下)

```
contracts                         叶子:仅依赖 effect
  └─ shared                       运行时工具,子路径导出,无 barrel
       ├─ client-runtime          客户端共享(无根导出,必须 import 子路径)
       ├─ provider-core           adapter 接口 + ./client(浏览器/RN 安全) + ./server/*
       │    ├─ provider-acp       通用 ACP 适配器
       │    │    └─ provider-{grok,kiro,fx,...}   基于 ACP 的专用 flavor
       │    └─ provider-{pi,opencode,cursor,muse}  非 ACP 的原生适配器
       ├─ source-control-core     └─ source-control-{github,gitlab,...} → source-control-definitions(聚合)
       └─ secret-provider-core    └─ secret-provider-onepassword → secret-provider-definitions(聚合)
apps/server  依赖 provider-* / source-control-* / contracts / shared
apps/web / desktop / mobile  依赖 client-runtime / contracts / shared(+ 各 provider 的 ./client 与 *-definitions)
```

值得沿用的约定:

- **内部包 JIT 源码导出**:`exports` 直接指向 `./src/*.ts`(`types` 与 `import` 同值),内部包不需要构建步骤。
- **子路径导出代替 barrel**:`shared`、`client-runtime` 用子路径;root `vite.config.ts` 里用 `no-restricted-imports` 禁止 `@t3tools/client-runtime` 根导入。
- **provider 包双入口**:`./client`(UI 定义,必须浏览器/RN 安全)与 `./server/*`(server 专用);server 只能 import `provider-core/server/*`、contracts、shared,通过 `ProviderHost` 访问宿主能力,不得反向依赖 `apps/server`。
- **`*-definitions` 聚合包**:把一族可插拔实现(source-control、secret-provider)的元数据汇总,供 UI 无需拉取 server 代码即可枚举。
- **依赖版本集中在 `pnpm-workspace.yaml` 的 `catalog:`**,包内一律 `catalog:` / `workspace:*`;`patches/` 管理第三方补丁。
- **根脚本统一入口**:`dev` / `build` / `typecheck` / `test` 均通过 `vp run -r` 或 `--filter` 编排,`check:changed` 只检查改动影响面。

## 2. zulv 的 monorepo 结构

### 2.1 命名与基线

- 包 scope 统一为 `@zulv/*`(此前的 `zulv/monorepo`、`zulv/desktop` 不是合法 npm 包名,已更正为 `@zulv/monorepo`、`@zulv/desktop`)。
- 工具链:Vite+ `vp` + pnpm workspace(`apps/*`、`packages/*`);Node 版本由根 `devEngines` 固定。
- 共享依赖版本放在 `pnpm-workspace.yaml` 的 `catalog`(当前:`@types/node`、`@types/react`、`@types/react-dom`、`@vitejs/plugin-react`、`effect`、`react`、`react-dom`、`typescript`、`vite`、`vite-plus`)。

### 2.2 目录

```
zulv/
├─ apps/
│  ├─ server/            @zulv/server   控制面守护进程:RPC、编排、provider 宿主(bin: zulv)
│  ├─ web/               @zulv/web      UI(Vite),同时可由 server 托管
│  └─ desktop/           @zulv/desktop  Electron 桌面壳:拉起 server 子进程,窗口加载 server 托管的网页
├─ packages/
│  ├─ contracts/         @zulv/contracts        wire 契约(叶子包,无重逻辑)
│  ├─ shared/            @zulv/shared           跨端运行时工具(子路径导出)
│  ├─ client-runtime/    @zulv/client-runtime   客户端连接 + 领域状态(子路径导出)
│  ├─ provider-core/     @zulv/provider-core    adapter 接口;./client 与 ./server/*
│  └─ provider-acp/      @zulv/provider-acp     通用 ACP adapter
├─ docs/                 架构 / 运维 / 用户文档(本文所在)
├─ plan/                 想法与规划草稿
├─ scripts/              仓库级脚本(尚无脚本时无需 package.json,不属于 workspace)
├─ tsconfig.base.json    严格类型基线,无 DOM、无 types
├─ tsconfig.web.json     extends base + DOM + vite/client(web、desktop 使用)
├─ tsconfig.node.json    extends base + node types(server、provider-* 使用)
├─ vite.config.ts        根 Vite+ 配置(staged、lint typeAware/typeCheck)
└─ pnpm-workspace.yaml
```

> `shared`、`provider-core/server` 目前只有 `export {};` 占位文件,用于让 tsconfig 有输入;写入首个真实模块时删掉占位。已有真实模块的包:`provider-acp/server/connection`(ACP 的 JSON-RPC over stdio 连接)、`client-runtime/protocol`(`/ws` 帧的编解码)与 `client-runtime/threads`(thread 列表与对话记录的纯 reducer)。

### 2.3 依赖方向(强制)

```
contracts ← shared ← client-runtime ← web / desktop
                 ↖
                  provider-core ← provider-acp ← (provider-pi / omp / opencode / fx ...) ← server
```

规则:

1. **只向下依赖**。`contracts` 不依赖任何内部包;`apps/*` 之间互不依赖(例如 web 不得 import server)。
2. **跨进程只走 contracts**。server 与 web/desktop 之间的所有数据结构必须在 `contracts` 定义。
3. **provider 差异不外泄**。编排层与 UI 只读 capability,不判断 provider 名称;每个 provider 一个包,放在 `packages/provider-<name>`。
4. **`./client` 入口浏览器安全**。provider 包的 `./client` 不得引入 node 内置模块;server 代码放 `./server/*`。
5. **无 barrel、无根导出滥用**。`shared` / `client-runtime` 只用子路径(`@zulv/shared/foo`);需要时在根 `vite.config.ts` 增加 `no-restricted-imports` 强制。
6. **ACP 优先**。pi / omp / opencode / fx 先评估能否通过 `provider-acp` 接入;只有协议确实不兼容才新建原生 adapter 包。

### 2.4 tsconfig 分层

| 文件                 | 用途                                                                             | 使用者                              |
| -------------------- | -------------------------------------------------------------------------------- | ----------------------------------- |
| `tsconfig.base.json` | `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、bundler 解析 | contracts / shared / client-runtime |
| `tsconfig.web.json`  | + `DOM`、`vite/client`                                                           | apps/web                            |
| `tsconfig.node.json` | + `node` types                                                                   | apps/server、provider-*             |

包内 `tsconfig.json` 只写 `extends` 与 `include`,不重复编译选项。此前 `tsconfig.base.json` 带有 DOM 与 `vite/client`,不适合 server/contracts,已拆分。

### 2.5 包约定

- `package.json`:`"private": true`、`"type": "module"`、`version` 统一 `0.0.0`(发布前由发布脚本统一改写)。
- 内部包 `exports` 指向 `./src/*.ts`,不设构建步骤;只有 `apps/server`(发布 CLI)与 `apps/web` 需要构建。
- 通用脚本:`typecheck`(`tsc --noEmit`)、`test`(`vp test run --passWithNoTests`);app 额外有 `dev` / `build`。
- 依赖:内部包 `workspace:*`,共享三方依赖 `catalog:`。
- 新增三方依赖用 `vp add`,不要手改 `package.json`;新增依赖版本优先选择发布满 7 天的版本。

### 2.6 根脚本

| 命令                            | 作用                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------ |
| `vp run dev`                    | 并行启动 server(`--dev`)+ web,打开 http://127.0.0.1:5173                       |
| `vp run dev:server` / `dev:web` | 单独启动                                                                       |
| `vp run desktop`                | 构建网页并启动 Electron 桌面壳(首次要先 `vp run --filter @zulv/desktop setup`) |
| `vp run build`                  | 构建 `apps/*`                                                                  |
| `vp run typecheck`              | 全仓类型检查(带缓存,并发 4)                                                    |
| `vp run test`                   | 全仓测试                                                                       |
| `vp check [--fix]`              | 格式化 + lint + 类型检查(Vite+ 内置)                                           |

注意:`vp <name>` 是内置命令,`vp run <name>` 才是 package.json 脚本。

## 3. 演进路线

按需引入,避免提前堆结构(YAGNI);下列为触发条件与落点。

| 阶段 | 触发条件                          | 新增                                                                                               |
| ---- | --------------------------------- | -------------------------------------------------------------------------------------------------- |
| P1   | 开始接入首个 agent                | `provider-pi`、`provider-omp`、`provider-opencode`、`provider-fx`(先试 ACP,不兼容再做原生 adapter) |
| P1   | server 有真实 RPC                 | `contracts` 已采用 Effect Schema(`effect` 4,见第 5 节);`shared` 放通用工具                         |
| P2   | 需要 Git / PR / Issue 集成        | `source-control-core` + `source-control-<forge>` + `source-control-definitions`                    |
| P2   | 需要凭据管理                      | `secret-provider-core` + 实现 + `secret-provider-definitions`                                      |
| P2   | 远程访问                          | `packages/ssh`、`packages/tailscale`,必要时 `infra/relay`                                          |
| P3   | 出现原生能力(Rust/Swift)          | 顶层 `native/<name>/`,由 desktop 通过隔离子进程调用,不进入 main 启动路径                           |
| P3   | 需要官网 / 移动端                 | `apps/marketing`、`apps/mobile`(`client-runtime` 已为多端复用做好准备)                             |
| P3   | 修改模型可见文本(prompt/工具描述) | 顶层 `evals/`                                                                                      |
| P3   | 仓库级脚本出现                    | `scripts/` 加 `package.json` 并加入 `pnpm-workspace.yaml`                                          |
| P3   | 包数量变多、CI 变慢               | `check:changed` 脚本(只检查受影响包)、knip、`vp run -r --cache` 远程缓存                           |

### 新增 provider 包的步骤

1. `packages/provider-<name>/`,`package.json` 名称 `@zulv/provider-<name>`,`exports` 提供 `./client` 与 `./server/*`。
2. 依赖仅限 `@zulv/contracts`、`@zulv/shared`、`@zulv/provider-core`(基于 ACP 的再加 `@zulv/provider-acp`)。
3. `tsconfig.json` extends `../../tsconfig.node.json`;`./client` 内不得使用 node API。
4. 在 `apps/server` 的 provider 注册表登记,并在 `package.json` 增加 `workspace:*` 依赖。
5. 如 UI 需要展示,在 web 侧通过 `./client` 的 definition 接入,不要读 provider 名称做分支。

## 4. 本次改动清单

- 根:`package.json` 改名 `@zulv/monorepo` 并补齐脚本;`pnpm-workspace.yaml` 增加 catalog 项;`tsconfig.base.json` 加严并拆出 `tsconfig.web.json` / `tsconfig.node.json`。
- `apps/desktop`:包名改为 `@zulv/desktop`,补 `typecheck`、内部依赖;修复 `vite.config.ts` 未使用 import。
- 新增:`apps/server`、`apps/web`、`packages/{contracts,shared,client-runtime,provider-core,provider-acp}`(均为可通过 `vp run typecheck` / `vp check` 的最小骨架)。

## 5. 待决事项

- ~~Wire 契约 / schema 库选型~~:已定为 Effect Schema(`effect` 4,与 Dispatch 一致)。`contracts/src/ws.ts` 定义 `/ws` 通道的 `ClientMessage` / `ServerMessage`,server 用 `Schema.fromJsonString` 解码与编码。server 本身尚未改成 Effect 的 Layer / Service 写法。
- ~~`apps/web` 的 UI 框架~~:已定为 React 19(与 Dispatch 一致),暂不引入路由和 Tailwind。开发时 Vite(固定端口 5173)把 `/ws` 代理到 server(27182),不改写 Origin;server 以 `--dev` 启动时才放行 5173 的 Origin。server 不再托管页面,生产环境由谁托管 `apps/web/dist` 留到打包 CLI 时决定。
- ~~`apps/desktop` 的壳技术~~:已定为 Electron(见第 6 节"桌面壳")。还没有打包和安装包。
- ~~是否沿用 Dispatch 的事件溯源编排~~:已采用简化版(见第 6 节):纯函数 `decide` → 单事务 `sink` → outbox `worker`,用 `node:sqlite` 同步 API,不用 Effect 的 Layer / Service。

## 6. ADE MVP 实现现状

按 [`ADE-MVP.md`](ADE-MVP.md) 落地在本仓库里(没有另建 `ade-mvp`),M1–M11 均已实现并有测试覆盖;与该文档的差异见下。

| 里程碑                            | 位置                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| M1 ACP 连接 / 假 agent / 冒烟脚本 | `provider-acp/src/server/connection.ts`、`apps/server/test/fake-agent.ts`、`apps/server/scripts/acp-smoke.ts` |
| M2 契约                           | `contracts/src/ade.ts`(实体、命令、事件、流项)、`rpc.ts`(`/ws` 帧)                                            |
| M3 存储与决策                     | `apps/server/src/{db,decide,projection,eventLog,sink,bus}.ts`                                                 |
| M4 outbox 与 worker               | `apps/server/src/{outbox,worker}.ts`                                                                          |
| M5 适配器、会话、摄取             | `apps/server/src/provider/{adapter,acpAdapter,sessions,ingestor}.ts`、`executors.ts`、`core.ts`               |
| M6 WebSocket                      | `apps/server/src/{ws,subscriptions,auth}.ts`                                                                  |
| M7 客户端运行时                   | `client-runtime/src/{connection,reducer,store,threadStore,shellStore}.ts`                                     |
| M8 界面                           | `apps/web/src/*.tsx`                                                                                          |
| M9 停止与审批                     | `decide.ts`(命令分支)、`executors.ts`、`sessions.ts`(10 秒看门狗)                                             |
| M10 检查点与 diff                 | `apps/server/src/checkpoint.ts`                                                                               |
| M11 崩溃恢复                      | `core.ts`(启动对账、事件裁剪)、`main.ts`(优雅退出)                                                            |

运行:`vp run dev`,打开 server 打印的 `http://127.0.0.1:5173/#token=…`。数据在 `~/.zulv`(`ZULV_HOME` 可改)。
`ZULV_PROVIDER` 选择 provider(默认 `acp`):`acp` 用 `ZULV_AGENT_COMMAND` 指定任意 ACP agent 的命令行(例如 `opencode acp`),不设置时用内置的 fake agent;`pi` 驱动 `pi --mode rpc`(`ZULV_PI_COMMAND` 可改命令,默认 `pi`)。

与 `ADE-MVP.md` 的差异:

- 校验库用 Effect Schema(与已有 contracts 一致),没有引入 zod。
- 启动 token 首次生成后存进库(`meta.auth_token`),而不是每次启动重新生成:这样服务端重启后浏览器能带着旧 token 自动重连。
- 服务端的整条主链路是工厂函数(`startCore`)而不是模块级单例,便于用 `:memory:` 库做测试。
- 已完成的文本在界面里仍按纯文本显示,尚未引入 Markdown 渲染。
- `apps/server` 把 `@zulv/client-runtime` 作为 devDependency,只用于测试"reducer 与服务端投影逐字段一致"和重连行为。

### 第二个 provider:pi

pi 不说 ACP,它的协议是 `pi --mode rpc`(stdin/stdout 上的 JSONL,命令带字符串 id,其余是事件),所以是原生适配器 `packages/provider-pi`,与 `provider-acp` 并列,都实现 `provider-core` 的适配器接口。接入它逼出了这些边界:

- **capabilities**:`ProviderAdapter.capabilities`(目前只有 `approvals`)经 `hello` 的结果传给客户端。pi 的 RPC 模式没有权限请求,工具直接执行,所以它声明 `approvals: false`,界面如实提示"无法在这里拒绝",而不是按 provider 名字分支或模拟审批。
- **回合结束**:以 `agent_settled` 为准而不是 `agent_end`,因为自动重试、压缩会在 `agent_end` 之后再来一轮。
- **帧切分**:不能用 readline(它还会按 U+2028/U+2029 切行),`provider-pi` 自己按 LF 切。
- **扩展对话框**:pi 扩展发来的 select/confirm/input/editor 请求没人能回答,适配器统一回 `cancelled`,否则回合会挂住。
- **进程组清理**:从 `provider-acp` 里抽出 `provider-core/src/server/processGroup.ts`,两个 provider 共用。
- 冒烟脚本:`ZULV_PROVIDER=pi node apps/server/scripts/provider-smoke.ts --cwd DIR --prompt TEXT`。

### 开发进程守护(不留孤儿进程)

`vp run dev` 被强杀或终端被关闭后,`node --watch` 和 pnpm 的 `node_modules/.bin/node`(其实是个 sh 包装脚本)会留下来:它们之后每次改文件都会重新拉起服务端、抢占 27182/5173 端口,表现为 `EADDRINUSE`,而且浏览器连上的是旧进程。根治办法在 `scripts/dev-supervisor.ts`:

- server 和 web 的 `dev` 脚本都由它包一层;文件变化时重启子进程(监视目录用 `--watch` 指定)。
- **祖先检测**(`packages/shared/src/node/orphan.ts`):启动时记下全部祖先进程,任何一个没了就连同子进程一起退出。只看直接父进程不够,`vp` 被杀后中间的 sh 还活着。服务端在 `--dev` 下自己也做同样的检测。
- **按树结束**:node 一律用 `process.execPath`(绕开 sh 包装),结束子进程时连同它的全部后代,并等它们都退出后才拉起下一个,否则新进程会撞上还没释放的端口。
- 服务端的优雅退出有 8 秒兜底,卡住也会退出;端口被占时给出带 `lsof` 提示的错误,而不是堆栈。

### dev / prod 两种模式

server 以 `--dev` 启动即为 dev(`vp run dev`),否则是 prod。`hello` 的结果带 `mode`,界面据此决定要不要显示 dev 面板。dev 额外开放两个 RPC(prod 返回 `not_found`):

- `getDiagnostics`:进程 pid / 启动时间、provider 及其能力、WebSocket 客户端数、活着的会话数、运行中的 run 数、outbox 的 pending / running / failed。
- `probeProvider`:开一个临时会话再关掉,确认 provider 真的能起来(spawn + 握手),返回耗时或错误。

界面底部的 `DevPanel`(`apps/web/src/DevPanel.tsx`)每 3 秒拉一次诊断,显示 WebSocket 状态、provider 健康检查结果和这些计数。

### 排队

线程里已有活跃(`starting` / `running` / `waiting`)或排队的 run 时,`message.dispatch` 不再被拒绝,而是产生一个 `queued` 的 run(上限 20 条,超出才拒绝)。几条取舍:

- **用户消息条目延后生成**:排队时只把正文放在 `Run.queuedText`,轮到它开始时才生成用户消息条目并分配 ordinal。否则排队消息会因为 ordinal 更小而插到当前回合后续输出的前面。
- **下一条在同一个事务里开始**:`promoteNextQueued`(`decide.ts`,纯函数)与当前 run 的终态事件一起提交,所以不会出现"没有活跃 run、队列却卡住"的中间状态。completed / failed / interrupted、启动失败、重启恢复都走这条路。
- **取消排队**:对 `queued` 的 run 发 `run.interrupt`,它变成 `cancelled`,不会到达 agent。
- **停止当前 run 之后,队列里的下一条会接着开始**;要全部停掉,先取消排队再停止。
- **侧栏**:排队中和 `cancelled` 的 run 不算线程的"最近一次 run"(`isShellVisibleRun`),服务端 `loadShell` 与客户端 reducer 保持一致。

### 会话恢复

服务端重启、或 agent 进程退出之后,下一条消息会接回 agent 原来的对话,而不是开新会话。

- **会话 id 落库**:`provider_sessions(thread_id, provider)` 存 provider 自己的会话 id(`ProviderSession.nativeSessionId`),按 provider 分开存,换了 provider 不会把旧 id 拿去用。每次打开会话都写一次。
- **适配器负责接回**:`openSession({ resume })`。能接回就接回并报告 `resumed: true`,接不回就**开新会话并报告 `resumed: false`,不报错**。
  - ACP:agent 声明了 `sessionCapabilities.resume` 就用 `session/resume`,否则声明了 `loadSession` 就用 `session/load`,都没有或调用失败就 `session/new`。`session/load` 会先把历史当作 `session/update` 通知回放,那时还没有回合,通知被忽略,不会混进时间线。
  - pi:`--session-id <id>` 存在就接回、不存在就新建,所以 id 一直是同一个(`zulv-<threadId>`);`get_state` 的 `messageCount > 0` 才算接回。会话文件放在 `ZULV_HOME/pi-sessions`(`--session-dir`),不写进用户自己的 `~/.pi`。
- **如实告知**:线程里会出现一条 `notice` 条目:"已恢复此前的 agent 会话。",或者"已开启新的 agent 会话,它不记得此前的对话。"。线程的第一条消息不提示。
- 被重启打断的那一轮仍然标成"已中断",恢复的是对话上下文,不是那一轮。

### 线程 worktree

`thread.create` 带 `worktree: true`(项目必须是 Git 仓库,否则拒绝)时,线程在自己的 git worktree 里工作:`cwd` 指向它,多个线程对同一个仓库的改动互不干扰,项目目录保持原样。

- **路径与分支只由 id 决定**:`<ZULV_HOME>/worktrees/<projectId 前 8 位>/<threadId>`,分支 `zulv/<threadId 前 8 位>`(`worktreeFor`,纯函数),所以 `decide` 仍然是纯的,重复创建是幂等的。
- **惰性创建**:第一次运行时才 `git worktree add`(`provider-turn.start` 执行器里,`worktree.ts` 的 `ensureWorktree`)。已存在就跳过;分支已存在就复用;目录被手动删掉但 git 还登记着就先 `git worktree prune`。创建失败(例如仓库还没有提交)时这一轮标为失败,提示"创建 worktree 失败:…",不会在错误的目录里跑 agent。
- 新分支从项目**当前的 HEAD** 切出。worktree 里只有已提交的文件:被 `.gitignore` 的东西(`node_modules`、`.env` 等)不会带过去。
- 检查点、diff、会话恢复都照常工作(检查点的 ref 在共享的仓库里,不同 worktree 互不冲突)。
- 清理见下一节:删除线程时可以选择丢弃 worktree 和分支,也可以保留。

### 删除线程与 worktree 清理

`thread.delete { discardWorktree }` 删除线程。

- **前提**:线程里没有运行中或排队的消息,否则拒绝("先停止运行并取消排队"),界面上按钮也是灰的。
- **`thread.deleted` 事件**:投影里线程的全部数据(runs、条目、请求、检查点)和它存的 provider 会话 id 随之清掉;事件日志里的历史保留,订阅者靠它收到删除通知(侧栏移除该线程,打开着的线程页回到空白)。
- **`thread.cleanup` 副作用**(提交之后执行,幂等,可重放,失败会重试):关掉线程的 agent 会话;删除 `refs/ade/checkpoints/<threadId>/*`,被它们引用的对象才能被 `git gc` 回收;`discardWorktree` 为 true 时再删 worktree 目录和分支。
- **丢弃是破坏性的**:`git worktree remove --force` 加 `git branch -D`,未提交的改动和未合并的提交都会丢。所以界面先用 `getWorktreeStatus` 查出"有多少文件未提交、分支上有多少项目当前 HEAD 里没有的提交",让用户在"删除并丢弃"和"只删除线程,保留 worktree"之间选。
- **只会删 `<ZULV_HOME>/worktrees` 之内的目录**:即使库里的路径被改坏,也不会删到别处。

### 终端

线程的"终端"按钮打开服务端的 pty(默认 `$SHELL -l`),cwd 是线程的 `cwd`(worktree 线程在 worktree 里,必要时先创建它)。

- **服务端拥有终端**:每个线程最多一个,打开已有的就是接回它。关闭面板、刷新页面、断网都不会结束它;只有"结束终端"、删除线程、服务端退出才会杀进程(连同它起的所有子进程)。服务端重启后终端不会保留。
- **输出走独立的流,不进事件表**:`subscribeTerminal` 推 `snapshot` / `output` / `exit`。服务端每个终端保留最近 256K 字符,输出按 16ms 合并成一批;`offset` 是已产生的字符总数,断线重连带上它就只补发错过的部分,游标太旧或不合法就发快照(客户端清屏重画)。客户端(`terminalSession.ts`)按偏移去重,重叠的部分只取新的那截。
- **输入不排队**:断线期间的按键直接丢弃,补发过期的按键没有意义。单次输入上限 64KB,窗口大小限制在 1–500。
- **依赖**:服务端用 `@lydell/node-pty`(预编译的二进制作为可选依赖,没有安装脚本),不用 `node-pty`:后者靠 `install` 脚本编译,会要求放开 pnpm 的构建脚本白名单。前端用 `@xterm/xterm` 和 `@xterm/addon-fit`,点开终端时才加载。
- **安全**:终端等于在本机执行任意命令,所以和其他接口一样必须带启动 token、校验 Origin;远程访问的鉴权(第 7 节)做完之前不要放开 `127.0.0.1`。

### 鉴权与远程

登录凭据有三种,`hello` 的第一帧带其中一种:

- **owner token**:启动时随机生成存在库里,启动日志里打印成 `#token=…` 链接;全部权限。
- **配对码**(`#pair=…`):owner(或 admin 会话)在界面"设备与配对"里生成,**一次性、默认 5 分钟、最长 1 小时**;新设备用它登录,换到一个长期会话,结果里的 `sessionToken` 只回给这一次登录,客户端存进 `localStorage`,以后用它登录。
- **会话 token**:带权限范围,可以随时撤销;撤销后对应的连接立刻被断开,token 立刻失效。

会话 token 和配对码在库里只存 SHA-256 哈希。登录失败按来源地址限流(60 秒内 10 次),超过就不再校验凭据。

**权限范围**(`REQUIRED_SCOPE`,每个 RPC 都要对应一项,新增方法时类型检查会强制写明):

| scope      | 能做什么                                                                      |
| ---------- | ----------------------------------------------------------------------------- |
| `read`     | 看项目、线程、改动、worktree 状态                                             |
| `write`    | 发消息、批准工具调用、新建/删除线程。**注意:这意味着 agent 能在本机执行命令** |
| `terminal` | 打开、输入、订阅终端(等同于一个 shell)                                        |
| `admin`    | 添加项目、生成配对、查看/撤销会话、诊断                                       |

没有对应权限的请求返回 `forbidden`;界面据此隐藏做不了的按钮(服务端仍会校验)。

**开放远程访问**(默认仍只听 `127.0.0.1`):

- `ZULV_HOST=0.0.0.0` 开放监听,此时**必须**用 `ZULV_ALLOWED_ORIGINS`(逗号分隔的完整来源,如 `https://zulv.example.com`)写明网页的来源,否则启动失败:没有它,浏览器的握手一定被 Origin 校验拒绝。
- `ZULV_PUBLIC_URL` 是对外地址,生成配对链接用(默认取第一个来源)。
- 服务端不处理 TLS:在前面放反向代理、Tailscale 或 SSH 隧道。明文 HTTP 上 token 和终端输入都是裸奔的。
- 非 dev 时服务端托管 `apps/web/dist`(`vp run build` 之后;`ZULV_WEB_DIST` 可指向别处),带内容安全策略(只加载同源脚本)、`nosniff`、哈希资源长期缓存,并拒绝路径穿越。

### MCP:让 agent 反向调用 ADE

服务端在 `POST /mcp` 提供一个无状态的 MCP 服务(Streamable HTTP,JSON 响应,不支持 SSE:GET 返回 405)。没有用 SDK,只实现 `initialize` / `ping` / `tools/list` / `tools/call`(`mcp.ts`)。

| 工具                             | 权限  | 作用                                             |
| -------------------------------- | ----- | ------------------------------------------------ |
| `list_projects` / `list_threads` | read  | 项目与线程(含最近一次 run 的状态)                |
| `get_thread`                     | read  | 线程的 run、待批准的请求、最近的条目(长文本截断) |
| `get_turn_diff`                  | read  | 某一轮改了什么(需要检查点)                       |
| `create_thread` / `send_message` | write | 新建线程、给线程发消息(线程忙就排队)             |

- **认证沿用登录体系**:`Authorization: Bearer <owner token 或会话 token>`,工具按权限范围过滤,看不到的工具调用会得到明确的"缺少权限"。带了 `Origin` 头就必须在允许列表里(防 DNS rebinding)。
- **agent 自己的令牌**:开 agent 会话时,服务端为这个线程签发一个**进程内的令牌**(不落库),通过 ACP 的 `mcpServers` 交给 agent。它**只有 `read`,并且只能看自己所在的项目**(别的项目的线程等同于不存在);会话关闭、线程删除、服务端退出时作废。所以 agent 默认不能用 `create_thread` / `send_message` 去指挥别的线程;要这样用,得显式配对一个带 `write` 的会话给外部客户端。
- **只在 agent 声明支持时才传**:ACP 的 `agentCapabilities.mcpCapabilities.http` 为 true 才传 `mcpServers`,而且令牌是在这时才签发的(`mcpServers` 是个函数),不会白白签发用不上的凭据。pi 目前不接。
- 已用真实的 opencode 验证:agent 调用了 `list_threads` 并报出了线程标题。

### 桌面壳(Electron)

`apps/desktop`:主进程拉起服务端子进程,窗口加载服务端托管的同一个网页。壳本身没有业务逻辑,服务端仍然拥有文件系统、agent 进程和状态。

- **服务端怎么跑**:壳用 Electron 自带的 Node(`ELECTRON_RUN_AS_NODE=1`,Electron 45 带的是 Node 24)直接跑 `apps/server/src/bin.ts`——它能直接执行 TypeScript,也带 `node:sqlite`,`@lydell/node-pty` 的预编译二进制同样能用,所以不需要单独装 Node,也不需要打包服务端。
- **启动流程**:用固定端口(默认 27183,`ZULV_DESKTOP_PORT` 可改)启动 → 等服务端打印 `open:` 地址 → 窗口加载它(带 owner token)。启动失败(提前退出、20 秒内没就绪)会弹出对话框,附上服务端最后的输出;端口被占用时会给出换端口的提示。
- **为什么固定端口**:网页的 `localStorage` 按来源(含端口)隔离,端口每次随机的话,主题等偏好和配对会话下次启动就丢了。默认值与命令行服务端的 27182 错开,两者可以同时运行。
- **数据目录独立**:默认放在应用的 userData 目录(`ZULV_HOME` 可覆盖),不和命令行启动的服务端共用同一个数据库;同一个数据目录只允许一个实例(单实例锁)。
- **不留孤儿进程**:退出时先 SIGTERM 让服务端优雅退出(它会收拾 agent 和终端),9 秒没退再 SIGKILL;壳被强杀时服务端靠 `ZULV_EXIT_WITH_PARENT=1` 盯着直接父进程,自己退出。服务端意外退出时,壳弹出提示后关闭。
- **窗口的安全设置**:`contextIsolation`、`sandbox`,没有 `nodeIntegration`,没有 preload——页面只通过同源的 WebSocket 和服务端说话。只许停在服务端的来源上,外部的 http(s) 链接交给系统浏览器,其他协议一律不打开;只放行"写剪贴板"(复制配对链接)一项权限。
- **PATH**:从 Finder / Dock 启动的应用 PATH 很短,找不到装在用户目录里的 `pi`、`opencode`,所以启动服务端前向登录 shell 要完整的 PATH。provider 通过环境变量(`ZULV_PROVIDER`、`ZULV_AGENT_COMMAND`)选择,界面里还没有设置入口。
- **运行**:`vp run desktop`(先构建网页再启动)。`electron` 的二进制是 postinstall 脚本下载的,pnpm 默认不跑它,所以第一次要手动 `vp run --filter @zulv/desktop setup`;是否把 `electron` 加进 pnpm 的构建脚本白名单由你决定,我没有改它。`scripts/start.mjs` 启动前会去掉环境里的 `ELECTRON_RUN_AS_NODE`(VS Code 一类的终端会设置它,否则 Electron 会当成 Node 运行并报 `bad option`)。
- **还没做**:打包成安装包(签名、公证、自动更新)、应用内设置、托盘。
