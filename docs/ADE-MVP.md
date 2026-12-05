# ADE MVP 实现步骤

本文是“参照 Dispatch（T3 Code fork）做一个自己的 ADE”的具体施工单。每一步给出要建的文件、
数据结构、关键代码、验收方法，以及真实仓库里对应的位置。

- 新项目建在本仓库旁边（例如 `../ade-mvp`），不要建在本仓库里。
- 本文件是未跟踪文件。本仓库 `AGENTS.md` 规定不提交实现计划，所以不要 `git add` 它，或者把它挪进新项目。
- 标了“已验证”的片段在本机 Node v24.14.0 / Git 上实际跑过；其余是按真实代码结构缩减出来的骨架，需要你自己补全。

## 0. 范围与选型

### MVP 完成后能做什么

1. 添加一个本地目录作为项目，在里面建线程。
2. 发一条消息，agent 的回复、思考、工具调用流式出现在时间线里。
3. agent 请求权限时出现审批卡片，批准或拒绝后继续。
4. 运行中可以停止。
5. 回合结束后看到这一轮改了哪些文件，点开看 diff。
6. 刷新页面或断网重连后，时间线从断点续上，不丢、不重。
7. 服务端崩溃重启后，数据不坏，未完成的运行被明确标成“已中断”。

### 刻意不做

| 不做                            | 原因                                                                       |
| ------------------------------- | -------------------------------------------------------------------------- |
| 多 provider、多账号实例         | 一个 ACP 适配器就能接多数 agent；第二个 provider 留到 MVP 之后用来检验接口 |
| 排队、steer、fork、子代理、交接 | 真实仓库 `Orchestrator.ts` 1.8 万行里的大头，全是这些                      |
| 重启后恢复 provider 会话        | 需要 agent 支持 `session/load`；MVP 重启后开新会话并在界面提示             |
| 检查点回滚                      | 必须同时回滚 provider 的对话，ACP agent 普遍做不到                         |
| 终端、worktree、MCP、PR         | 都是在主链路之上的独立能力                                                 |
| 桌面端、移动端、远程、配对      | 只做本机浏览器；但保留“服务端拥有一切”的边界，之后能直接接上               |
| Effect                          | 真实仓库全程用 Effect + `effect/rpc`；MVP 用普通 async + zod，降低起步成本 |

### 技术选型

- Node ≥ 24：直接运行 `.ts`（类型擦除），自带 `node:sqlite`。
- 包管理：pnpm workspace。
- 服务端依赖：`ws`、`zod`。
- 前端：Vite + React，状态用 `useSyncExternalStore`，不引状态库。
- 测试：vitest。
- Provider 协议：ACP v1（`protocolVersion: 1`）。真实仓库会协商 v2 预览并回退 v1，MVP 只做 v1。

一个影响全局的简化：`node:sqlite` 的 `DatabaseSync` 是同步 API，Node 又是单线程，
所以“读状态 → 决策 → 开事务 → 写 → 提交”可以写成一个同步函数，中途不会被别的命令插入。
真实仓库因为全异步，需要按线程加锁（[`ThreadCommandExecutor.ts`](apps/server/src/orchestration-v2/ThreadCommandExecutor.ts)）；MVP 不需要。

## 1. 最终结构

```text
ade-mvp/
  package.json  pnpm-workspace.yaml  tsconfig.base.json
  packages/
    contracts/src/
      index.ts            # 实体、命令、事件、流项、RPC 的 zod schema
  apps/
    server/src/
      main.ts             # 启动：开库、恢复、起 worker、起 WS
      db.ts               # 打开数据库、PRAGMA、建表、tx()
      decide.ts           # 纯函数：状态 + 命令 → 事件 + 副作用意图
      projection.ts       # 读投影、把事件写进投影表
      sink.ts             # dispatch(command) 与 write(events)：单事务提交 + 发布
      bus.ts              # 进程内发布订阅
      outbox.ts           # enqueue / claimNext / settle / reconcileAfterRestart
      worker.ts           # 认领并执行副作用
      provider/
        jsonrpc.ts        # stdio 上的 JSON-RPC
        acpAdapter.ts     # ACP → AdapterEvent
        adapter.ts        # 适配器接口
        sessions.ts       # threadId → 会话（子进程）
        ingestor.ts       # AdapterEvent → 领域事件
      checkpoint.ts       # 隐藏 ref 捕获、numstat、diff
      ws.ts               # RPC 与订阅
    server/test/
      fake-agent.ts       # 不花钱的 ACP agent
      mainline.test.ts
    web/src/
      connection.ts       # 唯一的重连负责人
      threadStore.ts      # 订阅、游标、投影
      reducer.ts          # 纯函数：投影 + 事件 → 投影
      App.tsx  Sidebar.tsx  Timeline.tsx  Composer.tsx  ApprovalCard.tsx  DiffPanel.tsx
```

主链路（MVP 版）：

```text
Composer ──dispatchCommand──▶ ws.ts ──▶ sink.dispatch
                                          │ decide()  纯函数
                                          │ 一个事务：回执 + 事件 + 投影 + outbox
                                          ▼
                                   bus.publish ──▶ 订阅流 ──▶ threadStore ──▶ Timeline
                                          │
                               worker 认领 provider-turn.start
                                          ▼
                              sessions.ensure ─▶ acpAdapter.startTurn
                                          │  session/update …
                                          ▼
                              ingestor ──▶ sink.write（事件 + 投影，同一事务）──▶ bus
```

## 2. 领域模型

### 实体

| 实体           | 关键字段                                                                                  | 说明                          |
| -------------- | ----------------------------------------------------------------------------------------- | ----------------------------- |
| Project        | `id, name, rootPath, isGit`                                                               | 普通增删查，不走事件          |
| Thread         | `id, projectId, title, cwd, createdAt, updatedAt`                                         |                               |
| Run            | `id, threadId, ordinal, status, userItemId, stopRequested, startedAt, completedAt, error` | 一次“用户发消息到 agent 停下” |
| TurnItem       | `id, threadId, runId, ordinal, type, status, text, tool, updatedAt`                       | 时间线的一行                  |
| RuntimeRequest | `id, threadId, runId, title, options[], status, selectedOptionId`                         | 审批                          |
| Checkpoint     | `runId, threadId, files[{path, additions, deletions}], capturedAt`                        | 一轮的改动摘要                |

`TurnItem.type`：`user_message | assistant_message | reasoning | tool_call | error`。
`TurnItem.status`：`running | completed | failed`。

真实仓库同时有 message 和 turn item 两套实体；MVP 合并成 turn item 一种，时间线就是按 `ordinal` 排序的 turn item。

### Run 状态机

```text
starting ──▶ running ◀──▶ waiting
   │            │            │
   └────────────┴────────────┴──▶ completed | failed | interrupted
```

- `starting`：命令已提交，`provider-turn.start` 还没送到 provider。
- `waiting`：有待处理的审批。
- 线程里只允许一个未结束的 run。有活跃 run 时再发消息，决策器直接拒绝（MVP 不排队）。

### 命令（客户端能发的只有 4 个）

| 命令                      | 字段                                       | 产生的事件                                     | 产生的副作用              |
| ------------------------- | ------------------------------------------ | ---------------------------------------------- | ------------------------- |
| `thread.create`           | `commandId, threadId, projectId, title`    | `thread.created`                               | 无                        |
| `message.dispatch`        | `commandId, threadId, runId, itemId, text` | `run.created`、`turn-item.updated`（用户消息） | `provider-turn.start`     |
| `run.interrupt`           | `commandId, threadId, runId`               | 见 M9                                          | `provider-turn.interrupt` |
| `runtime-request.respond` | `commandId, threadId, requestId, optionId` | `runtime-request.updated`、`run.updated`       | `runtime-request.respond` |

所有 id 由客户端生成（`crypto.randomUUID()`），重发同一条命令时 id 不变。真实仓库的 `message.dispatch` 同样由调用方带上
`commandId`、`threadId`、`messageId`，但 run id 由服务端派生；MVP 把 run id 也交给客户端，是为了让决策器保持纯函数（不生成 id）。

### 事件（6 种，全部携带完整实体）

`thread.created`、`run.created`、`run.updated`、`turn-item.updated`、`runtime-request.updated`、`checkpoint.captured`。

每个事件的 `payload` 是该实体的完整最新值，不是增量。这是从真实仓库学来的最省事的设计：

- 投影和客户端 reducer 都只是“按 id 覆盖”。
- 同一实体的连续更新可以只留最后一条（真实仓库的合并逻辑见 [`ThreadLiveEventCoalescer.ts`](apps/server/src/orchestration-v2/ThreadLiveEventCoalescer.ts)）。

代价是长消息流式更新时事件表会膨胀，M11 用裁剪解决。

### 副作用（outbox 里的 4 种）

| 类型                      | 负载                  | 进程丢失后 |
| ------------------------- | --------------------- | ---------- |
| `provider-turn.start`     | `runId`               | 作废       |
| `provider-turn.interrupt` | `runId`               | 作废       |
| `runtime-request.respond` | `requestId, optionId` | 作废       |
| `checkpoint.capture`      | `runId`               | 重新排队   |

“作废 / 重放”的划分照搬真实仓库的 `PROCESS_BOUND_EFFECT_TYPES` 与 `REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS`
（[`EffectOutbox.ts`](apps/server/src/orchestration-v2/EffectOutbox.ts) 第 147–169 行）：凡是依赖一个已经死掉的子进程的，重放没有意义。

## 3. 数据库

列的取法照真实仓库：能查询的字段单独成列，完整实体放 `payload_json`
（对照 [`055_OrchestrationV2.ts`](apps/server/src/persistence/Migrations/055_OrchestrationV2.ts) 和
[`OrchestrationV2/Foundation.ts`](apps/server/src/persistence/Migrations/OrchestrationV2/Foundation.ts)）。

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- schema_version, pruned_through

CREATE TABLE projects (
  project_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  is_git INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  command_id TEXT,                 -- provider 产生的事件为 NULL
  thread_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX events_thread_sequence_idx ON events(thread_id, sequence);

CREATE TABLE command_receipts (
  command_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  command_type TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  result_sequence INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected')),
  error TEXT
);

CREATE TABLE effect_outbox (
  effect_id TEXT PRIMARY KEY,
  command_id TEXT,
  thread_id TEXT NOT NULL,
  effect_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_error TEXT
);
CREATE INDEX effect_outbox_claim_idx ON effect_outbox(status, available_at, created_at);

CREATE TABLE projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
  updated_at TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE projection_runs (
  run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  status TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE UNIQUE INDEX projection_runs_thread_ordinal_idx ON projection_runs(thread_id, ordinal);
CREATE TABLE projection_turn_items (
  turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE INDEX projection_turn_items_thread_ordinal_idx ON projection_turn_items(thread_id, ordinal);
CREATE TABLE projection_runtime_requests (
  runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT NOT NULL,
  status TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE projection_checkpoints (
  run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, payload_json TEXT NOT NULL
);
```

事务辅助函数（已验证）：

```ts
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
```

用 `BEGIN IMMEDIATE` 而不是 `BEGIN`：真实仓库的说明是它能避免“先读后写”时 `busy_timeout` 救不了的冲突
（[`nodeSqliteClient.ts`](packages/shared/src/nodeSqliteClient.ts) 第 1120 行附近）。

## 4. 线上协议

一条 WebSocket，JSON 文本帧，三种形状：

```jsonc
// 请求 / 响应
{ "id": 2, "method": "dispatchCommand", "params": { "type": "message.dispatch", "commandId": "…", … } }
{ "id": 2, "result": { "sequence": 41 } }
{ "id": 2, "error": { "code": "rejected", "message": "A run is already active." } }

// 订阅：请求的 id 就是订阅号，之后的推送都带它
{ "id": 3, "method": "subscribeThread", "params": { "threadId": "…", "afterSequence": 41 } }
{ "sub": 3, "item": { "kind": "snapshot", "snapshotSequence": 41, "projection": { … } } }
{ "sub": 3, "item": { "kind": "event", "sequence": 42, "event": { "type": "turn-item.updated", … } } }
{ "id": 4, "method": "unsubscribe", "params": { "sub": 3 } }
```

| 方法                          | 入参                       | 返回                                               |
| ----------------------------- | -------------------------- | -------------------------------------------------- |
| `hello`                       | `token`                    | `{}`；必须是连接后的第一帧                         |
| `listProjects` / `addProject` | `-` / `path`               | 项目列表 / 新项目                                  |
| `dispatchCommand`             | Command                    | `{ sequence }`                                     |
| `subscribeShell`              | `afterSequence?`           | 流：线程列表快照 + `thread.created` / `run.*` 事件 |
| `subscribeThread`             | `threadId, afterSequence?` | 流：线程快照或补发事件，然后实时事件               |
| `unsubscribe`                 | `sub`                      | `{}`                                               |
| `getTurnDiff`                 | `threadId, runId`          | `{ patch, truncated }`                             |

流项的形状与真实仓库的 `OrchestrationV2ThreadStreamItem` 一致（`snapshot` / `event`，
见 [`orchestrationV2.ts`](packages/contracts/src/orchestrationV2.ts) 第 4458 行）。

## 5. 施工步骤

每一步结束都应该能跑、能提交。M1–M5 完全没有界面，靠测试和脚本验收。

### M0 仓库骨架

- 建 `ade-mvp`，`git init`，写 `pnpm-workspace.yaml`（`apps/*`、`packages/*`）。
- `tsconfig.base.json` 至少包含：`module`/`moduleResolution: NodeNext`、`noEmit`、`allowImportingTsExtensions`、
  `erasableSyntaxOnly`、`verbatimModuleSyntax`、`strict`、`noUncheckedIndexedAccess`
  （对照本仓库 [`tsconfig.base.json`](tsconfig.base.json)）。
- 根脚本：`typecheck`（`tsc --noEmit`）、`test`（`vitest run`）。

验收：`node apps/server/src/main.ts` 直接打印一行；一个必过的 vitest 用例通过。

### M1 用脚本驱动一个 ACP agent

这是整个项目风险最高的一环，所以最先做，而且先不碰数据库和界面。

1. 把附录 A 的 `jsonrpc.ts` 和附录 B 的 `fake-agent.ts` 抄进去。
2. 写 `apps/server/scripts/acp-smoke.ts`，按顺序发：

   ```jsonc
   → initialize       { "protocolVersion": 1,
                        "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false } }
   ← { "protocolVersion": 1, "agentCapabilities": { … } }
   → session/new      { "cwd": "/abs/path", "mcpServers": [] }
   ← { "sessionId": "…" }
   → session/prompt   { "sessionId": "…", "prompt": [{ "type": "text", "text": "…" }] }
   ← 通知 session/update { "sessionId": "…", "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "…" } } }
   ← 请求 session/request_permission { "sessionId", "toolCall": { "toolCallId", … }, "options": [{ "optionId", "name", "kind" }] }
   → { "outcome": { "outcome": "selected", "optionId": "…" } }     // 或 { "outcome": { "outcome": "cancelled" } }
   ← session/prompt 的响应 { "stopReason": "end_turn" }
   → 通知 session/cancel { "sessionId": "…" }                      // 之后 prompt 的响应是 stopReason: "cancelled"
   ```

3. 先对 fake agent 跑通，再换成一个真实 agent（从 ACP Registry 里挑一个本机已登录的，
   例如本仓库文档提到的 `claude-agent-acp`）。命令和参数做成脚本参数，不要写死。

要记住的协议事实（都能在 [`schema-v1.gen.ts`](packages/effect-acp/src/_generated/schema-v1.gen.ts) 里核对）：

- `session/prompt` 的响应要等整个回合结束才回来，期间的输出全靠 `session/update` 通知。
- `stopReason` 取值：`end_turn`、`max_tokens`、`max_turn_requests`、`refusal`、`cancelled`。
- 权限选项的 `kind`：`allow_once`、`allow_always`、`reject_once`、`reject_always`。把 agent 给的 `optionId` 原样传回，不要自己造。
- 发了 `session/cancel` 之后，所有还没回答的权限请求必须用 `cancelled` 回答。
- 工具调用状态：`pending`、`in_progress`、`completed`、`failed`。
- `clientCapabilities` 里把 `fs` 和 `terminal` 都声明为不支持，agent 就会用它自己的读写和终端，MVP 不用实现这些回调。

验收：脚本对 fake agent 和一个真实 agent 都能打印出完整回复和 `stopReason`；发 `session/cancel` 能拿到 `cancelled`。

### M2 契约包

`packages/contracts/src/index.ts` 用 zod 写出第 2 节的全部内容，并导出推导类型：

```ts
import { z } from "zod";

const Iso = z.string();
export const RunStatus = z.enum([
  "starting",
  "running",
  "waiting",
  "completed",
  "failed",
  "interrupted",
]);
export const ACTIVE_RUN_STATUSES = ["starting", "running", "waiting"] as const;

export const Thread = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  cwd: z.string(),
  createdAt: Iso,
  updatedAt: Iso,
});
export const Run = z.object({
  id: z.string(),
  threadId: z.string(),
  ordinal: z.number().int().positive(),
  status: RunStatus,
  userItemId: z.string(),
  stopRequested: z.boolean(),
  startedAt: Iso.nullable(),
  completedAt: Iso.nullable(),
  error: z.string().nullable(),
});
export const TurnItem = z.object({
  id: z.string(),
  threadId: z.string(),
  runId: z.string(),
  ordinal: z.number().int().positive(),
  type: z.enum(["user_message", "assistant_message", "reasoning", "tool_call", "error"]),
  status: z.enum(["running", "completed", "failed"]),
  text: z.string(),
  tool: z.object({ kind: z.string(), nativeId: z.string() }).nullable(),
  updatedAt: Iso,
});
export const RuntimeRequest = z.object({
  id: z.string(),
  threadId: z.string(),
  runId: z.string(),
  title: z.string(),
  options: z.array(z.object({ optionId: z.string(), name: z.string(), kind: z.string() })),
  status: z.enum(["pending", "resolved", "cancelled"]),
  selectedOptionId: z.string().nullable(),
});
export const Checkpoint = z.object({
  runId: z.string(),
  threadId: z.string(),
  capturedAt: Iso,
  files: z.array(z.object({ path: z.string(), additions: z.number(), deletions: z.number() })),
});

const event = <T extends string, P extends z.ZodTypeAny>(type: T, payload: P) =>
  z.object({ type: z.literal(type), threadId: z.string(), occurredAt: Iso, payload });
export const DomainEvent = z.discriminatedUnion("type", [
  event("thread.created", Thread),
  event("run.created", Run),
  event("run.updated", Run),
  event("turn-item.updated", TurnItem),
  event("runtime-request.updated", RuntimeRequest),
  event("checkpoint.captured", Checkpoint),
]);

export const ThreadProjection = z.object({
  thread: Thread,
  runs: z.array(Run),
  turnItems: z.array(TurnItem),
  runtimeRequests: z.array(RuntimeRequest),
  checkpoints: z.array(Checkpoint),
});
export const ThreadStreamItem = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    snapshotSequence: z.number(),
    projection: ThreadProjection,
  }),
  z.object({ kind: z.literal("event"), sequence: z.number(), event: DomainEvent }),
]);
```

`Command` 同样写成 `z.discriminatedUnion("type", […])`，字段见第 2 节的表。

规则：服务端在入口处用 `Command.parse` 校验入站命令；从数据库读出的 `payload_json` 也要过 schema。
以后改事件结构时，库里的旧事件必须还能解码（真实仓库的说法是：schema 变更影响的是启动时的存量历史，不只是实时流量）。

验收：`typecheck` 通过；一个测试对每种命令和事件各做一次 `parse` 往返。

### M3 存储、决策器、单事务提交

**`decide.ts`**：纯函数，不读库、不取时间、不生成 id。本步只实现 `thread.create` 和 `message.dispatch`。

```ts
export type EffectRequest =
  | { type: "provider-turn.start"; runId: string }
  | { type: "provider-turn.interrupt"; runId: string }
  | { type: "runtime-request.respond"; requestId: string; optionId: string }
  | { type: "checkpoint.capture"; runId: string };

export type Decision =
  | {
      ok: true;
      events: DomainEvent[];
      effects: EffectRequest[];
      cancelEffectTypes?: EffectRequest["type"][];
    }
  | { ok: false; error: string };

export function decide(
  state: ThreadProjection | null,
  command: Command,
  ctx: { now: string; project: Project | null },
): Decision {
  switch (command.type) {
    case "thread.create": {
      if (state !== null) return { ok: false, error: "Thread already exists." };
      if (ctx.project === null) return { ok: false, error: "Unknown project." };
      const thread = {
        id: command.threadId,
        projectId: ctx.project.id,
        title: command.title,
        cwd: ctx.project.rootPath,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      };
      return {
        ok: true,
        effects: [],
        events: [
          { type: "thread.created", threadId: thread.id, occurredAt: ctx.now, payload: thread },
        ],
      };
    }
    case "message.dispatch": {
      if (state === null) return { ok: false, error: "Unknown thread." };
      if (command.text.trim() === "") return { ok: false, error: "Empty message." };
      if (state.runs.some((run) => ACTIVE_RUN_STATUSES.includes(run.status as never)))
        return { ok: false, error: "A run is already active." };
      const run = {
        id: command.runId,
        threadId: state.thread.id,
        ordinal: state.runs.length + 1,
        status: "starting" as const,
        userItemId: command.itemId,
        stopRequested: false,
        startedAt: null,
        completedAt: null,
        error: null,
      };
      const item = {
        id: command.itemId,
        threadId: state.thread.id,
        runId: run.id,
        ordinal: Math.max(0, ...state.turnItems.map((i) => i.ordinal)) + 1,
        type: "user_message" as const,
        status: "completed" as const,
        text: command.text,
        tool: null,
        updatedAt: ctx.now,
      };
      return {
        ok: true,
        events: [
          { type: "run.created", threadId: run.threadId, occurredAt: ctx.now, payload: run },
          { type: "turn-item.updated", threadId: run.threadId, occurredAt: ctx.now, payload: item },
        ],
        effects: [{ type: "provider-turn.start", runId: run.id }],
      };
    }
    // run.interrupt 与 runtime-request.respond 在 M9 加
  }
}
```

**`projection.ts`**：

- `loadProjection(threadId): ThreadProjection | null`：按线程读 5 张投影表。
- `applyEvent(event)`：按事件类型对相应投影表做 `INSERT … ON CONFLICT(主键) DO UPDATE`。

**`sink.ts`**：两个入口，都是同步函数。

```ts
export function dispatch(command: Command): { sequence: number } {
  const outcome = tx(db, () => {
    const existing = getReceipt(command.commandId);
    if (existing) return { replayed: true as const, receipt: existing, stored: [] };

    const state = loadProjection(command.threadId);
    const decision = decide(state, command, { now: nowIso(), project: lookupProject(command) });
    if (!decision.ok) {
      const receipt = insertReceipt(
        command,
        "rejected",
        latestSequence(command.threadId),
        decision.error,
      );
      return { replayed: false as const, receipt, stored: [] };
    }
    const stored = decision.events.map((event) => appendEvent(command.commandId, event));
    for (const s of stored) applyEvent(s.event);
    for (const type of decision.cancelEffectTypes ?? []) cancelUnsettled(command.threadId, type);
    for (const effect of decision.effects) enqueue(command.commandId, command.threadId, effect);
    const sequence = stored.at(-1)?.sequence ?? latestSequence(command.threadId);
    const receipt = insertReceipt(command, "accepted", sequence, null);
    return { replayed: false as const, receipt, stored };
  });

  // 提交之后才对外可见
  if (outcome.receipt.status === "rejected") throw new CommandRejected(outcome.receipt.error ?? "");
  bus.publish(outcome.stored);
  worker.wake();
  return { sequence: outcome.receipt.result_sequence };
}

/** provider 和 worker 回写状态用：没有回执，其余相同。 */
export function write(
  threadId: string,
  events: DomainEvent[],
  effects: EffectRequest[] = [],
): void {
  const stored = tx(db, () => {
    const stored = events.map((event) => appendEvent(null, event));
    for (const s of stored) applyEvent(s.event);
    for (const effect of effects) enqueue(null, threadId, effect);
    return stored;
  });
  bus.publish(stored);
  if (effects.length > 0) worker.wake();
}
```

必须守住的三条（都对应真实仓库 [`EventSink.ts`](apps/server/src/orchestration-v2/EventSink.ts) `commitCommand` 的行为）：

1. 回执、事件、投影、outbox 在同一个事务里。任何一项失败，全部回滚。
2. 发布和唤醒 worker 发生在提交之后。
3. 同一个 `commandId` 第二次到来：不再决策，直接返回第一次的结果（被拒绝的也一样返回拒绝）。

验收（`sink.test.ts`，库用 `:memory:`）：

- 同一条 `message.dispatch` 发两次，事件表只多 2 行，两次返回同一个 `sequence`。
- 有活跃 run 时再发消息，抛 `CommandRejected`，事件表不变，回执表多一行 `rejected`。
- 让 `applyEvent` 抛错，事务回滚后事件表、回执表、outbox 都没有新行。
- `decide` 的单测不需要数据库。

### M4 outbox 与 worker

**`outbox.ts`**：

- `enqueue`：插入 `pending`，`available_at = now`。
- `claimNext()`（已验证）：原子地把一行从 `pending` 改成 `running` 并返回。同一线程已有 `running` 的副作用时不再认领，保证每个线程的副作用串行。

  ```sql
  UPDATE effect_outbox
  SET status = 'running', attempt_count = attempt_count + 1, updated_at = ?
  WHERE effect_id = (
    SELECT c.effect_id FROM effect_outbox c
    WHERE c.status = 'pending' AND c.available_at <= ?
      AND NOT EXISTS (
        SELECT 1 FROM effect_outbox r WHERE r.thread_id = c.thread_id AND r.status = 'running'
      )
    ORDER BY c.available_at, c.created_at, c.effect_id
    LIMIT 1
  )
  RETURNING *
  ```

- `settle(effectId, "succeeded" | "failed", error?)`、`retryLater(effectId, delayMs, error)`、`cancelUnsettled(threadId, type)`。

**`worker.ts`**：

```ts
export function startWorker(executors: Executors) {
  let waiter: (() => void) | null = null;
  const wake = () => {
    waiter?.();
    waiter = null;
  };

  async function run(effect: OutboxRow) {
    try {
      await executors[effect.effect_type](JSON.parse(effect.payload_json), effect);
      settle(effect.effect_id, "succeeded");
    } catch (error) {
      const retryable = effect.effect_type === "checkpoint.capture" && effect.attempt_count < 3;
      if (retryable) retryLater(effect.effect_id, 1000 * 2 ** effect.attempt_count, String(error));
      else {
        settle(effect.effect_id, "failed", String(error));
        executors.onPermanentFailure?.(effect, error); // 把失败写回领域状态，见 M5
      }
    }
    wake(); // 同线程的下一条可能可以认领了
  }

  (async () => {
    for (;;) {
      const effect = claimNext();
      if (effect === undefined) {
        await new Promise<void>((resolve) => (waiter = resolve));
        continue;
      }
      void run(effect); // 不 await：不同线程并行
    }
  })();
  return { wake };
}
```

`retryLater` 到期的行需要一个定时唤醒：每次空转前查 `MIN(available_at)`，用 `setTimeout` 到点调 `wake()`。

本步用假的执行器（记录调用即可）。

这里有一个会导致死锁的坑，必须现在就定下规则：**`provider-turn.start` 的执行器在“把 prompt 发出去”之后就返回，不等回合结束。**
ACP 的 `session/prompt` 要到回合结束才响应；如果执行器等它，这条副作用会一直是 `running`，
同线程后面的 `provider-turn.interrupt` 和 `runtime-request.respond` 永远认领不到。
回合的结束走另一条路：适配器事件流 → ingestor。真实仓库的 `startTurn` 也是返回 `void`，输出走独立的事件流
（[`ProviderAdapter.ts`](packages/provider-core/src/server/ProviderAdapter.ts) 第 770–916 行）。

验收（`worker.test.ts`）：

- 提交一条 `message.dispatch` 后，假执行器收到一次 `provider-turn.start`，行变成 `succeeded`。
- 同线程两条副作用严格按顺序执行；不同线程的可以同时处于 `running`。
- 执行器抛错：`checkpoint.capture` 重试后成功；其它类型直接 `failed` 并触发 `onPermanentFailure`。
- 测试里不用 `sleep`：等一个具体信号（例如执行器被调用时 resolve 的 Promise）。

### M5 适配器、会话、摄取

**`provider/adapter.ts`**：MVP 的适配器边界。上层只认这个接口，不认 ACP。

```ts
export type AdapterEvent =
  | {
      type: "item.updated";
      runId: string;
      nativeKey: string;
      item: {
        type: "assistant_message" | "reasoning" | "tool_call";
        status: "running" | "completed" | "failed";
        text: string;
        tool: { kind: string; nativeId: string } | null;
      };
    }
  | {
      type: "item.delta";
      runId: string;
      nativeKey: string;
      itemType: "assistant_message" | "reasoning";
      text: string;
    }
  | {
      type: "request.opened";
      runId: string;
      nativeKey: string;
      title: string;
      options: { optionId: string; name: string; kind: string }[];
    }
  | {
      type: "turn.terminal";
      runId: string;
      status: "completed" | "interrupted" | "failed";
      error: string | null;
    };

export interface ProviderSession {
  startTurn(input: { runId: string; text: string }): void; // 发出去就返回
  interruptTurn(): void;
  respondToRequest(input: { nativeKey: string; optionId: string }): void;
  onEvent(listener: (event: AdapterEvent) => void): void;
  close(): Promise<void>;
}
export interface ProviderAdapter {
  openSession(input: { threadId: string; cwd: string }): Promise<ProviderSession>;
}
```

**`provider/acpAdapter.ts`**：ACP → `AdapterEvent` 的翻译表。

| ACP                                                                   | 翻译成                                                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `agent_message_chunk`                                                 | `item.delta`，`nativeKey = "a:" + 段号`                                              |
| `agent_thought_chunk`                                                 | `item.delta`，`nativeKey = "r:" + 段号`                                              |
| `tool_call`                                                           | `item.updated`，`nativeKey = "t:" + toolCallId`；`pending`/`in_progress` → `running` |
| `tool_call_update`                                                    | 与已知的工具调用合并非空字段后发 `item.updated`                                      |
| 请求 `session/request_permission`                                     | `request.opened`，`nativeKey = "p:" + JSON-RPC id`；把 resolve 存进 Map 等回答       |
| `session/prompt` 响应 `end_turn` / `max_tokens` / `max_turn_requests` | `turn.terminal completed`                                                            |
| `session/prompt` 响应 `cancelled`                                     | `turn.terminal interrupted`                                                          |
| `session/prompt` 响应 `refusal`、请求报错、子进程在回合中退出         | `turn.terminal failed`                                                               |
| 其余 `sessionUpdate`（`plan`、`usage_update` 等）                     | MVP 忽略，记一行日志                                                                 |

分段规则：ACP v1 的文本块没有消息 id。连续的同类文本块属于同一段；一旦出现别的类型（另一种文本或工具调用），段号加一。

每条到达终态的路径都要收尾（真实仓库把它列为多个适配器都踩过的坑，见 [`03_providers.md`](docs/internals/03_providers.md) 的 Terminal settlement）：
发 `turn.terminal` 之前，把还在 `running` 的条目发一次终态的 `item.updated`，把还没回答的权限请求用 `cancelled` 回掉。

**`provider/sessions.ts`**：`Map<threadId, ProviderSession>`。

- `ensure(threadId, cwd)`：没有就 `openSession`（spawn → `initialize` → `session/new`），并把 `onEvent` 接到 ingestor。
- 子进程退出：从 Map 删除。下次 `ensure` 会开新会话，agent 不记得之前的对话。MVP 接受这一点，并在该线程写一条 `error` 条目说明上下文已重置。
- spawn 用 `detached: true`，结束时 `process.kill(-pid)` 杀整个进程组，否则 agent 起的子进程会变成孤儿
  （对照 [`processGroup.ts`](packages/provider-core/src/server/processGroup.ts)）。只杀自己 spawn 时拿到的 pid。
- 服务端退出时（`SIGINT`/`SIGTERM`）关闭全部会话。

**`provider/ingestor.ts`**：`AdapterEvent` → 领域事件。

- id 映射：应用自己的 id 是主键，provider 的 id 只是引用。`turnItemId = runId + ":" + nativeKey`，`requestId` 同理。
- `ordinal`：每个线程在内存里维护一个计数器，初值是库里的最大 `ordinal`。
- 文本节流：`item.delta` 只追加到内存里的条目并标脏。每 50ms 把脏条目各写一条 `turn-item.updated`（完整实体）。
  收到任何非 delta 事件前先同步冲刷一次，保证顺序。
- `request.opened`：写 `runtime-request.updated`（`pending`）和 `run.updated`（`waiting`）。
- `turn.terminal`：冲刷 → 写收尾的条目 → 待处理的请求改 `cancelled` → `run.updated`（终态、`completedAt`、`error`）；
  项目是 Git 仓库时附带副作用 `checkpoint.capture`。这些在一次 `sink.write` 里提交。
- 过期保护：事件的 `runId` 不是该线程当前活跃的 run 就丢弃（真实仓库对应 `EventSink.writeIfRunCurrent`）。

**`provider-turn.start` 执行器**：

1. 读 run。状态不是 `starting` 就直接返回（已被停止）。
2. `sessions.ensure`。失败则写 `run.updated`（`failed`）加一条 `error` 条目，返回。
3. 捕获基线检查点（M10 才实现，先留空函数）。失败只记日志，不阻止回合。
4. `sink.write`：`run.updated`（`running`，`startedAt`）。
5. `session.startTurn({ runId, text })`，返回。

验收（`mainline.test.ts`，用 fake agent，不起 WebSocket）：

- 发一条消息，等到 `run.updated` 为 `completed`。投影里有 1 条用户消息和 1 条 `assistant_message`，文本等于 fake agent 的全部输出。
- 流式期间同一条目的 `turn-item.updated` 事件数明显少于 fake agent 发出的块数（节流生效）。
- fake agent 可执行文件路径写错：run 变成 `failed`，时间线有 `error` 条目，没有残留 `running` 的条目。
- 回合中途杀掉 fake agent：run 变成 `failed`，所有条目都到终态。
- 把一次真实对话的 `AdapterEvent` 序列录成 ndjson 放进 `fixtures/`，写一个回放测试直接喂给 ingestor。
  真实仓库的做法是录真实 provider 的协议帧回放，理由是“手写的协议帧是在猜线上行为”。

到这里，服务端主链路已经完整，只是还没有人能连上来。

### M6 WebSocket 服务与订阅

**`bus.ts`**：`publish(stored[])`，`on(threadId | "*", listener)`。只在提交之后被调用。

**`ws.ts`**：

- 监听 `127.0.0.1`。升级请求检查 `Origin` 是否在允许列表里（开发时是 Vite 的地址）。
- 启动时生成随机 token 并打印带 token 的地址（`http://localhost:5173/#token=…`）。连接的第一帧必须是 `hello` 且 token 正确（用 `timingSafeEqual` 比较），否则关闭。
  这不是可选项：服务端能让 agent 在本机执行命令，没有这两道检查的话，你打开的任何网页都能连上 `ws://localhost` 并发命令。
- 处理函数只做三件事：解析入参、调用一个服务函数、把错误映射成 `error` 帧。逻辑不写在处理函数里
  （真实仓库的规则见 [`02_effect-services.md`](docs/internals/02_effect-services.md)，原因是同一能力以后还要被 MCP 工具、CLI 调用）。

**`subscribeThread`**：

```ts
function subscribeThread(
  send: (item: ThreadStreamItem) => void,
  input: { threadId: string; afterSequence?: number },
) {
  const buffered: StoredEvent[] = [];
  let live = false;
  let last = 0;
  const push = (stored: StoredEvent) => {
    if (stored.sequence <= last) return;
    last = stored.sequence;
    send({ kind: "event", sequence: stored.sequence, event: stored.event });
  };
  // 先订阅，再读库
  const off = bus.on(input.threadId, (stored) => (live ? push(stored) : buffered.push(stored)));

  const highWater = latestSequence(input.threadId);
  const after = input.afterSequence;
  const canReplay =
    after !== undefined &&
    after <= highWater &&
    after >= prunedThrough() &&
    countEventsAfter(input.threadId, after) <= 2000;
  if (canReplay) {
    last = after;
    for (const stored of readEventsAfter(input.threadId, after)) push(stored);
  } else {
    const projection = loadProjection(input.threadId);
    if (projection === null) {
      off();
      throw new RpcError("not_found", "Unknown thread.");
    }
    last = highWater;
    send({ kind: "snapshot", snapshotSequence: highWater, projection });
  }
  for (const stored of buffered) push(stored);
  live = true;
  return off;
}
```

逻辑与真实仓库的 `subscribeOrchestrationV2Thread` 相同（[`ws.ts`](apps/server/src/ws.ts) 第 930–1090 行）：

- 游标比最高序号还大（换过库）、比已裁剪的位置还旧、或要补的事件太多：发快照。
- 否则补发游标之后的事件。
- 之后转实时。客户端和服务端都按 `sequence` 去重。

**`subscribeShell`**：同一套机制，监听 `"*"`，快照是 `{ projects, threads: [{ thread, latestRun }] }`，事件只放行 `thread.created`、`run.created`、`run.updated`。

**背压**：每次 `send` 前看 `socket.bufferedAmount`，超过 8MB 就关闭连接。客户端会带着游标重连，比在服务端无限堆内存安全。

**连接关闭**：取消该连接的全部订阅。

验收（`ws.test.ts`，真的起一个端口为 0 的服务，用 `ws` 当客户端）：

- 没发 `hello` 就发别的：连接被关闭。`Origin` 不在列表：升级被拒。
- 订阅 → 发消息 → 收到快照和后续事件，`sequence` 严格递增。
- 断开，再用最后的 `sequence` 订阅：只收到断开期间的事件，没有快照。
- 用一个比最高序号大的游标订阅：收到快照。
- 两个客户端订阅同一线程，收到相同的事件序列。

### M7 客户端运行时

三个文件，都不依赖 React，可以单测。

**`connection.ts`**：整个应用只有它负责重连。

- 状态：`connecting | open | waiting-retry | closed`。
- 重连延迟：`min(10s, 250ms × 2^n)` 加随机抖动。计数器只在连接稳定保持 5 秒后清零，避免“连上即断”的死循环一直用最短延迟。
- `request(method, params)`：断线时未完成的请求以 `ConnectionLost` 失败。
- `subscribe(method, params, onItem)`：记录在案；每次重连后自动重新订阅，`params` 通过回调取最新游标。
- **不自动重发命令。** 断线时界面显示“未确认，重试”；重试用同一个 `commandId`，服务端的回执保证不会执行两次。
  真实仓库的规则是“重连从不自动重放变更，重试与幂等属于每个操作自己”（[`09_connection-runtime.md`](docs/internals/09_connection-runtime.md)）。
- “连接是否正常”和“某个订阅是否已同步”是两个独立的状态，界面分别显示。

**`reducer.ts`**：

```ts
export function applyEvent(p: ThreadProjection, event: DomainEvent): ThreadProjection {
  switch (event.type) {
    case "thread.created":
      return { ...p, thread: event.payload };
    case "run.created":
    case "run.updated":
      return { ...p, runs: upsert(p.runs, event.payload, (r) => r.id) };
    case "turn-item.updated":
      return { ...p, turnItems: upsert(p.turnItems, event.payload, (i) => i.id) };
    case "runtime-request.updated":
      return { ...p, runtimeRequests: upsert(p.runtimeRequests, event.payload, (r) => r.id) };
    case "checkpoint.captured":
      return { ...p, checkpoints: upsert(p.checkpoints, event.payload, (c) => c.runId) };
  }
}
```

`upsert` 只替换命中的那一个元素，其余元素保持同一个对象引用。M8 的渲染性能依赖这一点。

**`threadStore.ts`**：

```ts
type State = { projection: ThreadProjection | null; sequence: number; synced: boolean };

function applyItem(state: State, item: ThreadStreamItem): State {
  if (item.kind === "snapshot")
    return { projection: item.projection, sequence: item.snapshotSequence, synced: true };
  if (state.projection === null || item.sequence <= state.sequence) return state;
  return {
    ...state,
    projection: applyEvent(state.projection, item.event),
    sequence: item.sequence,
  };
}
```

投影和游标必须在同一次赋值里更新。游标先走而数据没跟上，重连后就会永久漏掉一段。

验收：

- `reducer.test.ts`：把 M5 录的事件序列喂进去，结果与服务端 `loadProjection` 完全相等。这是防止两端投影逻辑分叉的唯一手段。
- `threadStore.test.ts`：同一个事件应用两次，状态不变；乱序到来的旧事件被忽略。
- `connection.test.ts`：服务端主动断开后自动重连，并用上次的游标重新订阅。

### M8 界面

布局：左侧 `Sidebar`（项目 + 线程），中间 `Timeline` + `Composer`，右侧 `DiffPanel`（M10）。

- Vite 开发服务器把 `/ws` 代理到服务端，页面只连同源地址。不要把服务端地址写进前端构建产物
  （真实仓库把“把 localhost 烘焙进 bundle”列为三大自伤方式之一，它会让所有远程浏览器静默失效）。
- 页面启动时从 `location.hash` 读 token，存进 `sessionStorage`，然后把 hash 从地址栏清掉。
- `Sidebar`：数据来自 `subscribeShell`。线程上显示最新 run 的状态点。
- `Timeline`：按 `ordinal` 排序渲染 turn item。每种 `type` 一个行组件，全部用 `React.memo` 包住，`key` 用条目 id。
- `Composer`：有活跃 run 时发送按钮变成停止按钮（M9）。发送时生成 `commandId`、`runId`、`itemId`。
- 不做乐观更新：服务端在本机，用户消息随事件回来即可。

流式渲染要守的规则（真实仓库的性能教训，见 [`AGENTS.md`](AGENTS.md) 的 Performance without compromise）：

- 一次事件只应让一行重渲染。用 React DevTools 的 Profiler 确认，流式输出时其它行不亮。
- `running` 状态的文本先按纯文本渲染，`completed` 后再走 Markdown。
- 只有用户本来就在底部时才自动滚到底；用户往上翻了就不动。
- 流式中的行不加 CSS 动画。
- MVP 不做虚拟列表。时间线超过几百行开始卡的时候再加（真实仓库用的是 `@legendapp/list`）。

验收（手动，用真实 agent）：

- 建项目、建线程、发消息，回复流式出现。
- 流式过程中刷新页面，时间线恢复并继续流式。
- 流式过程中停掉服务端再启动：页面自动重连；该 run 显示为已中断（M11 之前会卡在 running，属于已知）。
- 开两个标签页看同一线程，内容一致。

### M9 停止与审批

**决策器新增两个分支：**

```ts
case "run.interrupt": {
  const run = state?.runs.find((r) => r.id === command.runId);
  if (!run || !ACTIVE_RUN_STATUSES.includes(run.status as never) || run.stopRequested)
    return { ok: true, events: [], effects: [] };                       // 幂等：没什么可停的
  if (run.status === "starting")                                        // 还没送到 provider：直接结束，并取消那条副作用
    return { ok: true, effects: [], cancelEffectTypes: ["provider-turn.start"],
      events: [{ type: "run.updated", threadId: run.threadId, occurredAt: ctx.now,
        payload: { ...run, status: "interrupted", completedAt: ctx.now } }] };
  return { ok: true,
    events: [{ type: "run.updated", threadId: run.threadId, occurredAt: ctx.now,
      payload: { ...run, stopRequested: true } }],
    effects: [{ type: "provider-turn.interrupt", runId: run.id }] };
}
case "runtime-request.respond": {
  const request = state?.runtimeRequests.find((r) => r.id === command.requestId);
  if (!request || request.status !== "pending") return { ok: false, error: "Request is not pending." };
  if (!request.options.some((o) => o.optionId === command.optionId)) return { ok: false, error: "Unknown option." };
  const run = state!.runs.find((r) => r.id === request.runId)!;
  return { ok: true,
    events: [
      { type: "runtime-request.updated", threadId: request.threadId, occurredAt: ctx.now,
        payload: { ...request, status: "resolved", selectedOptionId: command.optionId } },
      { type: "run.updated", threadId: run.threadId, occurredAt: ctx.now, payload: { ...run, status: "running" } },
    ],
    effects: [{ type: "runtime-request.respond", requestId: request.id, optionId: command.optionId }] };
}
```

注意 `run.interrupt` 在 run 已送达 provider 后**不直接改状态**，只记 `stopRequested`。
状态由 provider 确认（`stopReason: "cancelled"`）后经 ingestor 改成 `interrupted`。
这样界面显示的“已停止”永远是真的。

**执行器：**

- `provider-turn.interrupt`：取会话；没有会话或 run 已结束就返回。调 `session.interruptTurn()`。
  适配器内部先把所有未回答的权限请求用 `cancelled` 回掉，再发 `session/cancel` 通知。
  同时启动一个 10 秒的看门狗：到点还没收到 `turn.terminal`，就杀进程组、自己补发 `turn.terminal interrupted`、丢弃会话。
- `runtime-request.respond`：`session.respondToRequest({ nativeKey, optionId })`。会话已不存在则把请求改成 `cancelled`。

**界面：**

- `ApprovalCard`：渲染 `pending` 的请求，按钮文字用 agent 给的 `name`，`kind` 以 `allow` 开头的放主位。点击后禁用，直到事件回来。
- 停止按钮：`stopRequested` 为真时显示“正在停止”。
- 每个请求都必须能被拒绝。不要在 MVP 里做“自动批准”：真实仓库的规则是不模拟 provider 自己不强制的权限模式，
  否则界面上承诺的安全级别是假的（[`03_providers.md`](docs/internals/03_providers.md) 的 Honest capabilities and permissions）。

验收：

- fake agent 的 `write` 场景：出现审批卡片，run 为 `waiting`；批准后工具条目 `completed`，run 最终 `completed`；拒绝后工具条目 `failed`。
- 流式中点停止：run 变 `interrupted`，没有残留 `running` 的条目。
- 审批等待中点停止：请求变 `cancelled`，run 变 `interrupted`。
- 发消息后立刻点停止（run 还在 `starting`）：run 变 `interrupted`，fake agent 从未收到 prompt。
- 给 fake agent 加一个不响应 `session/cancel` 的场景：看门狗到点后 run 仍然变 `interrupted`，子进程被杀。
- 同一个 `run.interrupt` 发两次：第二次不产生事件。

### M10 检查点与 diff

**`checkpoint.ts`**：ref 命名 `refs/ade/checkpoints/<threadId>/<runOrdinal>-<baseline|final>`。

捕获（已验证；用临时 index，所以不动用户的暂存区，也不在用户分支上产生提交）：

```sh
idx="$(git rev-parse --git-dir)/ade-index-$RANDOM"
GIT_INDEX_FILE="$idx" git read-tree HEAD          # 仓库还没有任何提交时改用 --empty
GIT_INDEX_FILE="$idx" git add -A -- .             # 尊重 .gitignore，包含未跟踪文件
tree=$(GIT_INDEX_FILE="$idx" git write-tree)
commit=$(GIT_AUTHOR_NAME=ade GIT_AUTHOR_EMAIL=ade@local \
         GIT_COMMITTER_NAME=ade GIT_COMMITTER_EMAIL=ade@local \
         git commit-tree "$tree" -p HEAD -m "ade checkpoint")   # 没有 HEAD 时去掉 -p
git update-ref "$ref" "$commit"
rm -f "$idx"
```

在 Node 里用 `execFile("git", [...], { cwd, env })` 逐条执行，参数走数组，不拼 shell 字符串。

读取：

```sh
git diff --numstat "$baseline" "$final"                                  # 每个文件的增删行数
git diff --no-color --no-ext-diff --no-textconv "$baseline" "$final"     # 完整补丁
```

接线：

- 基线：在 `provider-turn.start` 执行器的第 3 步捕获。失败只记日志，回合照常开始（真实仓库的 `captureRunBaseline` 也是这样处理）。
- 终点：ingestor 在 `turn.terminal` 时入队 `checkpoint.capture`。执行器捕获终点 ref，跑 `--numstat`，写 `checkpoint.captured`。
- run 的完成不等检查点。界面上“回合结束”和“改动摘要出现”是先后两件事
  （真实仓库：[`01_architecture.md`](docs/internals/01_architecture.md) 的 Turn completion and checkpoints）。
- `getTurnDiff`：按需执行完整 diff，输出设上限（例如 2MB，超出则截断并返回 `truncated: true`）。补丁正文不进事件、不进快照。
- 项目不是 Git 仓库（`isGit = 0`）：不捕获、不入队，界面不显示改动入口。

**`DiffPanel`**：`checkpoint.captured` 到达后在该 run 末尾显示“N 个文件，+A −D”。点开调用 `getTurnDiff`，按行首的 `+`/`-` 着色显示即可。

真实实现（[`GitVcsDriver.ts`](apps/server/src/vcs/GitVcsDriver.ts) 第 1275 行起）比这复杂得多：
私有对象目录、LFS、稀疏检出、子模块、合并状态。MVP 都不处理，已知后果：

- 每次捕获会往仓库的对象库写入松散对象；被 ref 引用的不会被 `git gc` 回收，所以删除线程时要删它的 ref。
- 仓库配置了 clean filter（如 LFS）时，`git add` 会执行它。

验收：

- 在临时 Git 仓库里跑：fake agent 加一个“改一个已跟踪文件、新建一个文件、删一个文件”的场景，`checkpoint.captured` 的 `files` 正好是这 3 个。
- 捕获前后 `git status --short` 和 `git log` 的输出完全相同。
- `.gitignore` 里的文件不出现在改动里。
- 非 Git 目录：run 正常完成，没有 `checkpoint.captured`，outbox 里没有 `checkpoint.capture`。

### M11 崩溃恢复与收尾

**启动时的对账**（`main.ts`，在起 worker 和 WebSocket 之前，一个事务内完成）：

```sql
-- 依赖已死子进程的副作用：作废
UPDATE effect_outbox SET status = 'cancelled', updated_at = ?,
  last_error = 'Cancelled because the server process ended before the effect completed.'
WHERE status IN ('pending', 'running')
  AND effect_type IN ('provider-turn.start', 'provider-turn.interrupt', 'runtime-request.respond');

-- 可以安全重做的：放回队列
UPDATE effect_outbox SET status = 'pending', available_at = ?, updated_at = ?
WHERE status = 'running' AND effect_type IN ('checkpoint.capture');
```

SQL 的写法取自真实仓库的对账逻辑（[`EffectOutbox.ts`](apps/server/src/orchestration-v2/EffectOutbox.ts) 第 553–585 行）。然后对每个仍处于 `starting`/`running`/`waiting` 的 run，
通过 `sink.write` 写入：

- 该 run 下所有 `running` 的条目 → `failed`。
- 该 run 下所有 `pending` 的请求 → `cancelled`。
- 一条 `error` 条目：“服务端重启，本次运行已中断，agent 的会话上下文已重置。”
- `run.updated` → `interrupted`。

真实仓库在这里会尝试恢复 provider 会话并续跑（`ProviderRuntimeRecoveryService`）；MVP 选择诚实地标成中断。

**事件裁剪**：启动时（以及每完成 N 个 run 后）删除 `sequence <= 最大序号 − 5000` 的事件，并把这个界限写进 `meta.pruned_through`。
投影是事实来源，事件表只是续传窗口，所以删旧事件不丢数据。`subscribeThread` 已经会在游标落到界限之前时改发快照。

**优雅退出**：`SIGINT`/`SIGTERM` → 停止接受新连接 → 关闭所有会话（杀进程组）→ 关库。

**端到端验收**（MVP 的完成定义）：

1. 用真实 agent 让它在一个 Git 仓库里新建并修改文件；审批、流式、改动摘要、diff 全部正常。
2. 流式中 `kill -9` 服务端进程，再启动：页面自动重连，run 显示已中断，时间线没有卡在“运行中”的行，可以立刻发下一条消息。
3. 回合刚结束、检查点还没捕获完时 `kill -9`，再启动：改动摘要随后出现（`checkpoint.capture` 被重新排队）。
4. 同一线程连续跑 20 轮后刷新页面：打开时间在可接受范围内，事件表行数有上限。
5. `ps` 确认服务端退出后没有残留的 agent 子进程。

## 6. 与真实仓库的对照

| MVP 文件                            | 真实仓库                                                              | 真实仓库多做了什么                                          |
| ----------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| `contracts/index.ts`                | `packages/contracts/src/orchestrationV2.ts`、`rpc.ts`                 | 约 100 种命令和事件；Effect Schema；每个 RPC 声明所需 scope |
| `decide.ts`                         | `orchestration-v2/Orchestrator.ts`                                    | 排队、steer、fork、子代理、交接、PR 监听、用量限制          |
| `sink.ts`                           | `orchestration-v2/EventSink.ts`                                       | 多种条件写入（`writeIfRunCurrent` 等）、provider 批量提交   |
| `projection.ts`                     | `orchestration-v2/ProjectionStore.ts`                                 | 有界快照、分页历史、全文检索                                |
| `outbox.ts` / `worker.ts`           | `EffectOutbox.ts` / `EffectWorker.ts`                                 | 18 种副作用、租约、并发上限、取消信号                       |
| `provider/adapter.ts`               | `packages/provider-core/src/server/ProviderAdapter.ts`                | capabilities、回滚、fork、历史注入、MCP                     |
| `provider/acpAdapter.ts`            | `packages/provider-acp`、`packages/effect-acp`                        | ACP v2、会话加载、模型与模式配置、客户端终端                |
| `provider/sessions.ts`              | `orchestration-v2/ProviderSessionManager.ts`                          | 多线程共享会话、空闲卸载、后台任务                          |
| `provider/ingestor.ts`              | `orchestration-v2/ProviderEventIngestor.ts`                           | 子代理路由、用量统计、失败分类                              |
| `checkpoint.ts`                     | `vcs/GitVcsDriver.ts`、`orchestration-v2/CheckpointService.ts`        | 恢复与回滚、子模块、多目录、LFS                             |
| `ws.ts`                             | `apps/server/src/ws.ts`、`auth/RpcAuthorization.ts`                   | 约 260 个方法、会话与 scope、流量窗口                       |
| `web/connection.ts`                 | `packages/client-runtime/src/connection/supervisor.ts`                | 多环境、离线探测、凭据续期                                  |
| `web/threadStore.ts` / `reducer.ts` | `client-runtime/src/state/threads.ts`、`orchestrationV2Projection.ts` | 缓存与持久化、渐进加载、历史分页                            |
| `test/fake-agent.ts`                | `apps/server/scripts/dev-replay-agent.ts`                             | 回放录制的真实对话                                          |

## 7. MVP 之后的顺序

每一项都不需要改动主链路的形状，这是前面坚持“事件 + outbox + 适配器接口”的回报。

1. **第二个 provider**：用来逼出 capabilities。原则是只声明 provider 真正支持的能力，上层按能力降级，不按名字判断。
2. **排队**：`message.dispatch` 在有活跃 run 时产生 `queued` 的 run；run 结束时由决策器启动下一个。
3. **会话恢复**：agent 声明 `loadSession` 时，重启后用 `session/load` 接回原对话。
4. **检查点恢复**：`git restore --source <ref> --worktree --staged`；provider 不能回滚对话就在动文件之前拒绝。
5. **worktree**：`git worktree add`，线程的 `cwd` 指向它。
6. **终端**：`node-pty` + xterm.js，输出走独立的流，不进事件表。
7. **MCP**：服务端起一个 MCP 端点，`session/new` 的 `mcpServers` 里带上，agent 就能反向调用 ADE 的能力。
8. **鉴权与远程**：把启动 token 换成配对链接 + 带 scope 的会话，每个 RPC 校验 scope；然后才能放开 `127.0.0.1`。
9. **Electron 壳**：主进程起服务端子进程，渲染进程加载同一个网页。

## 附录 A：`jsonrpc.ts`（已验证）

```ts
import { spawn, type ChildProcess } from "node:child_process";
import * as readline from "node:readline";

type Handler = (params: any) => unknown | Promise<unknown>;

export class JsonRpcPeer {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private requestHandlers = new Map<string, Handler>();
  private notificationHandlers = new Map<string, Handler>();
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;

  constructor(command: string, args: string[], cwd: string) {
    this.child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "inherit"],
      detached: process.platform !== "win32", // 自成进程组，结束时能连同它的子进程一起杀
    });
    this.exited = new Promise((resolve) => this.child.once("exit", (code) => resolve(code)));
    void this.exited.then(() => {
      for (const p of this.pending.values()) p.reject(new Error("agent process exited"));
      this.pending.clear();
    });
    readline.createInterface({ input: this.child.stdout! }).on("line", (line) => this.onLine(line));
  }

  onRequest(method: string, handler: Handler) {
    this.requestHandlers.set(method, handler);
  }
  onNotification(method: string, handler: Handler) {
    this.notificationHandlers.set(method, handler);
  }

  request<T>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }
  notify(method: string, params: unknown) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  kill() {
    if (this.child.pid === undefined || this.child.exitCode !== null) return;
    try {
      if (process.platform === "win32") this.child.kill();
      else process.kill(-this.child.pid, "SIGTERM");
    } catch {}
  }

  private write(message: unknown) {
    this.child.stdin!.write(JSON.stringify(message) + "\n");
  }

  private onLine(line: string) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.method !== undefined && m.id !== undefined) {
      // 对方发来的请求
      const handler = this.requestHandlers.get(m.method);
      if (!handler) {
        this.write({
          jsonrpc: "2.0",
          id: m.id,
          error: { code: -32601, message: "Method not found" },
        });
        return;
      }
      Promise.resolve(handler(m.params)).then(
        (result) => this.write({ jsonrpc: "2.0", id: m.id, result }),
        (e) =>
          this.write({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: String(e) } }),
      );
    } else if (m.method !== undefined) {
      // 通知
      void this.notificationHandlers.get(m.method)?.(m.params);
    } else if (m.id !== undefined) {
      // 我方请求的响应
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    }
  }
}
```

上线前要补的：stdin 写入失败（`EPIPE`）的处理；`SIGTERM` 后若干秒未退出则 `SIGKILL`；把 stderr 收进日志而不是继承。

## 附录 B：`fake-agent.ts`（已验证）

```ts
import * as readline from "node:readline";

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let nextId = 1000;
const pending = new Map<number, (result: any) => void>();
let cancelled = false;

const update = (sessionId: string, u: unknown) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });

async function prompt(id: number, sessionId: string, text: string) {
  cancelled = false;
  for (const word of `echo: ${text}`.split(" ")) {
    if (cancelled) return send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: word + " " },
    });
    await sleep(20);
  }
  if (text.includes("write")) {
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tc1",
      title: "Write a.txt",
      kind: "edit",
      status: "pending",
    });
    const reqId = nextId++;
    const outcome = await new Promise<any>((resolve) => {
      pending.set(reqId, resolve);
      send({
        jsonrpc: "2.0",
        id: reqId,
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "tc1" },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      });
    });
    const ok = outcome.outcome?.outcome === "selected" && outcome.outcome.optionId === "allow";
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc1",
      status: ok ? "completed" : "failed",
    });
    if (outcome.outcome?.outcome === "cancelled")
      return send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
  }
  send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize")
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (m.method === "session/new")
    send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "s1" } });
  else if (m.method === "session/prompt")
    void prompt(m.id, m.params.sessionId, m.params.prompt[0].text);
  else if (m.method === "session/cancel") cancelled = true;
  else if (m.id !== undefined && pending.has(m.id)) {
    pending.get(m.id)!(m.result);
    pending.delete(m.id);
  }
});
```

用法：`new JsonRpcPeer(process.execPath, ["apps/server/test/fake-agent.ts"], cwd)`。

各步骤需要你自己往里加的场景（按消息文本里的关键字触发）：

| 关键字  | 行为                                    | 用在             |
| ------- | --------------------------------------- | ---------------- |
| `think` | 先发几块 `agent_thought_chunk` 再发正文 | M5 分段          |
| `edit`  | 真的在 `cwd` 里改、建、删文件           | M10              |
| `hang`  | 收到 `session/cancel` 也不结束          | M9 看门狗        |
| `crash` | 流式到一半 `process.exit(1)`            | M5、M11          |
| `long`  | 连续输出几千块                          | M5 节流、M8 性能 |
