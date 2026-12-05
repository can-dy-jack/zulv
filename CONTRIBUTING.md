# 参与贡献

**中文** | [English](CONTRIBUTING.en.md)

使用说明见 [README.md](README.md)。

## 环境要求

- Node 26.13.1(见根 `package.json` 的 `devEngines`,由 Vite+ 管理)
- [Vite+](https://viteplus.dev)(全局 CLI `vp`)
- pnpm 10.18.0

拉取代码后先运行 `vp install`。

## 本地开发

```bash
# 同时启动 server(27182)和 web(5173)
vp run dev

# 指定 agent
ZULV_PROVIDER=pi vp run dev
ZULV_AGENT_COMMAND="opencode acp" vp run dev

# 单独启动
vp run dev:server
vp run dev:web
```

启动后终端会打印带 token 的地址,例如 `http://127.0.0.1:5173/#token=...`。dev 模式下 server 只额外放行 Vite dev server(5173)的 Origin。

## 目录结构

```text
apps/
  server/     Node WebSocket 服务:编排、SQLite 持久化、provider 会话、终端、worktree、MCP
  web/        React + Vite + TanStack Router 前端
  desktop/    Electron 桌面壳(拉起 server 子进程,窗口加载同一个网页)
packages/
  contracts/        线上边界:实体、命令、事件、RPC 的 schema(Effect Schema)
  shared/           运行时工具
  client-runtime/   客户端共享运行时:连接、重连、线程状态与 reducer
  provider-core/    adapter 接口
  provider-acp/     通用 ACP 适配器
  provider-pi/      pi 适配器
docs/               架构与实现文档
```

分层规则(依赖只向下)与演进路线见 [docs/monorepo-architecture.md](docs/monorepo-architecture.md)。

## 提交前检查

```bash
vp check          # 格式化、lint、类型检查
vp test           # 单元测试
vp run typecheck  # 各包 tsc --noEmit
vp run test       # 各包测试
```

## 约定

[AGENTS.md](AGENTS.md) 记录了 Vite+ 的用法,以及 `apps/web` 的主题、组件、快捷键、路由等约定。主要几条:

- 颜色、圆角只用语义 token(如 `var(--bg-panel)`),不写 hex。
- 新组件用 CSS Modules;Dialog、Menu 等交互原语封装在 `src/ui/`,业务代码不直接 import Radix。
- 快捷键只在 `src/commands/shortcuts.ts` 的 `SHORTCUTS` 表里登记,新增快捷键不要用 alt 组合。
- 路由用 TanStack Router,走 browser history 的 path,不用 hash。
