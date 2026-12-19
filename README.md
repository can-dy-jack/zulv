![zulv — 面向 Coding Agent 的统一控制面](./assets/promo-zh.png)

**中文** | [English](README.en.md)

面向 coding agent 的控制面(Agent Control Plane / ADE):在一个界面里管理项目与线程,驱动 pi、opencode 等 agent,实时查看回复、思考和工具调用,审批权限请求,查看每一轮改动的 diff,并内置终端。

## 特性

- **多 agent 接入**:支持任意 ACP agent(如 `opencode acp`),并原生适配 pi。
- **流式时间线**:agent 回复、思考折叠、工具调用卡片、改动胶囊;审批卡片、排队输入、运行中可随时停止。
- **可恢复**:刷新页面或断线重连后从断点续上;服务端崩溃重启后,未完成的运行会被标为“已中断”,数据不会损坏。
- **改动与 diff**:每一轮结束后按文件查看改动,支持 git worktree。
- **终端面板**:在界面里直接开终端。
- **MCP**:agent 可通过 `POST /mcp` 反向调用 ADE。
- **Web + 桌面版**:同一套界面,桌面版开箱即用。
- **主题与快捷键**:多套内置主题、可自定义强调色,命令面板与快捷键。
- **安全默认**:默认只监听 `127.0.0.1`,连接需要 token 并校验来源,支持配对链接。

## 快速开始

需要 [Vite+](https://viteplus.dev)(全局 CLI `vp`)和 Node 26.13.1,并确保要接入的 agent(如 `pi`、`opencode`)已安装且在 `PATH` 中。

```bash
git clone https://github.com/can-dy-jack/zulv.git
cd zulv
vp install
vp run build
vp run --filter @zulv/server start
```

终端会打印带 token 的地址,用浏览器打开即可:

```text
open: http://127.0.0.1:27182/#token=...
```

token 会被网页读取后立即从地址栏清除。数据保存在 `~/.zulv`。

### 选择 agent

不用在启动前指定:在新建线程的输入框里选 agent,线程建好后固定用它。内置 pi、Claude Code、Codex、omp、opencode、Grok Build、Antigravity、Kiro、fx、Devin 和不消耗额度的 Demo。默认开 pi、Claude Code、Codex(没装的会灰掉),其余在 设置 → 提供商 → 添加提供商 里添加(同一个可以加多份,各有自己的环境变量);Claude Code、Codex、Grok Build、Antigravity、Kiro 可以在那里一键安装到 zulv 自己的目录,其余的需要自己装好(没装的会灰掉,页面上有命令)。也能从 ACP Registry 搜索并安装别的 npx 类 agent,或填任意 ACP / pi 的启动命令(按空白切分,不经过 shell)。提供商页还能刷新状态、看版本,并在应用内登录。

### 桌面版

```bash
vp run --filter @zulv/desktop setup   # 首次:下载 Electron
vp run desktop                         # 构建网页并启动桌面壳
```

桌面版使用固定端口 27183,与命令行版默认的 27182 错开,两者可以同时运行。

## 配置

均为环境变量,也可以写进 `.env` 文件(格式同 dotenv,只读取 `ZULV_` 开头的变量)。server 和桌面版启动时依次读取当前目录、仓库根目录的 `.env` 和 `~/.zulv/.env`;优先级:真正的环境变量 > 当前目录 `.env` > 仓库根目录 `.env` > `~/.zulv/.env`。`~/.zulv/.env` 的位置固定,所以 `ZULV_HOME` 改到别处后也不影响它,桌面版从 Finder 启动时也能读到。

| 变量                   | 默认值                   | 说明                                               |
| ---------------------- | ------------------------ | -------------------------------------------------- |
| `ZULV_HOME`            | `~/.zulv`                | 数据目录(SQLite、worktrees、pi 会话)               |
| `ZULV_PORT`            | `27182`                  | server 端口;`0` 表示自动挑选空闲端口               |
| `ZULV_HOST`            | `127.0.0.1`              | 监听地址;改成非回环地址即开放远程访问              |
| `ZULV_ALLOWED_ORIGINS` | -                        | 逗号分隔的允许来源;设置非回环 `ZULV_HOST` 时必填   |
| `ZULV_PUBLIC_URL`      | 第一个允许来源           | 对外地址,用于生成配对链接                          |
| `ZULV_WEB_DIST`        | `apps/web/dist`          | 网页构建产物目录                                   |
| `ZULV_DESKTOP_PORT`    | `27183`                  | 桌面版端口(dev 渠道默认 `27193`)                   |
| `ZULV_CHANNEL`         | 打包版 `prod`,源码 `dev` | 桌面版渠道:`prod`/`dev` 的数据、端口、图标互相独立 |
| `ZULV_DIAGNOSTICS`     | dev 时开启               | `1`/`0` 开关底部开发信息栏(含未打包的桌面版)       |
| `ZULV_LOG_DIR`         | `$ZULV_HOME/logs`        | 文件日志目录(`server.log`;桌面版是系统日志目录)    |

### 远程访问

开放远程访问意味着任何持有凭据的人都能在这台机器上运行命令。请在前面加 TLS,并优先使用带作用域的配对链接而不是 owner token:

```bash
ZULV_HOST=0.0.0.0 \
ZULV_ALLOWED_ORIGINS=https://zulv.example.com \
ZULV_PUBLIC_URL=https://zulv.example.com \
vp run --filter @zulv/server start
```

## 参与贡献

开发环境、目录结构、测试与约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE)
