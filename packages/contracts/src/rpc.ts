import * as Schema from "effect/Schema";
import {
  StorageCleanupAction,
  ToolDetailAge,
  type BackupResult,
  type OldToolDetails,
  type RestoreSummary,
  type StorageReport,
} from "./storage.ts";
import {
  Attachment,
  type CheckpointFile,
  type RestorePreview,
  Command,
  MessageParams,
  Project,
  ServerMessageKey,
  ShellStreamItem,
  ThreadStreamItem,
  type ToolDetail,
  type TurnItem,
} from "./ade.ts";
import {
  PromptWordsParams,
  type PromptWordsResult,
  UsageSummaryParams,
  type ContextBreakdown,
  type ThreadStats,
  type UsageSummaryResult,
  type UsagePatternsResult,
  type CreditRateList,
} from "./usage.ts";
import type { PromptItem } from "./prompts.ts";
import {
  ManualMcpServer,
  PluginKeyValue,
  PluginSource,
  type PluginHookRun,
  type PluginInfo,
  type PluginList,
  type PluginPreview,
  type PluginServerConfig,
} from "./plugins.ts";

// /ws 通道:一条 WebSocket,JSON 文本帧。见 docs/ADE-MVP.md 第 4 节。
//
//   → { id, method, params }                请求;订阅请求的 id 就是订阅号
//   ← { id, result } | { id, error }        响应
//   ← { sub, item }                         订阅推送
//
// 连接后的第一帧必须是 hello,携带凭据:启动 token(owner)、配对码(换取一个会话)或此前换到的会话 token。
// 每个方法需要的权限见服务端 ws.ts 的 REQUIRED_SCOPE。

const Id = Schema.Number;

/** 输入/输出的模态。 */
export const Modality = Schema.Literals(["text", "image", "audio", "video", "pdf"]);
export type Modality = typeof Modality.Type;

/** 模型支持的一档思考强度;`id` 原样交给 agent,`name` 是 agent 给的显示名(没有就界面自己翻译 id)。 */
export const ThinkingLevel = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
});
export type ThinkingLevel = typeof ThinkingLevel.Type;

/** 模型的能力。字段全可选:不写 = 不知道(不是 0 / false)。 */
export const ModelCapabilities = Schema.Struct({
  /** 上下文窗口(tokens)。 */
  contextWindow: Schema.optionalKey(Schema.Number),
  /** 单次最大输出(tokens)。 */
  maxOutput: Schema.optionalKey(Schema.Number),
  input: Schema.optionalKey(Schema.Array(Modality)),
  /** 含 image 即能生成图片。 */
  output: Schema.optionalKey(Schema.Array(Modality)),
  reasoning: Schema.optionalKey(Schema.Boolean),
  /** agent 让用户选的上下文大小(例如 200K / 1M),升序;只有一个或没有这个字段就是不可选。 */
  contextWindows: Schema.optionalKey(Schema.Array(Schema.Number)),
  /** 可选的思考强度;没有这个字段是不知道,只有 off 是不支持。 */
  thinkingLevels: Schema.optionalKey(Schema.Array(ThinkingLevel)),
  defaultThinkingLevel: Schema.optionalKey(Schema.String),
  /** 这个模型能开 Ultracode(Claude Code 的"自行编排子任务"开关);没有这个字段是不知道或不支持。 */
  ultracode: Schema.optionalKey(Schema.Boolean),
  /**
   * agent 让用户选的速度档(ACP 的 `category: "speed"` 配置项,如 Codex 的 Standard / Fast / Ultrafast;更快更耗额度),
   * 第一项是标准速度;没有这个字段是不知道或不支持。
   */
  speeds: Schema.optionalKey(Schema.Array(ThinkingLevel)),
});
export type ModelCapabilities = typeof ModelCapabilities.Type;

export const ModelAllowance = Schema.Struct({
  level: Schema.Literals(["heavy", "moderate", "light"]),
  requestsPer5h: Schema.Number,
});
export type ModelAllowance = typeof ModelAllowance.Type;

export const ModelPricingTier = Schema.Literals(["low", "medium", "high"]);
export type ModelPricingTier = typeof ModelPricingTier.Type;

export const ModelTokenRates = Schema.Struct({
  /** 输入单价(美元 / 1M tokens)。 */
  input: Schema.Number,
  /** 缓存读取单价(美元 / 1M tokens)。 */
  cacheRead: Schema.optionalKey(Schema.Number),
  /** 输出单价(美元 / 1M tokens)。 */
  output: Schema.Number,
});
export type ModelTokenRates = typeof ModelTokenRates.Type;

export const ModelPricing = Schema.Struct({
  /** Provider 给的按账号/套餐计费档位(低/中/高);免费直接用 `AgentModel.free`。 */
  tier: Schema.optionalKey(ModelPricingTier),
  /** 主模型单价(美元 / 1M tokens)。 */
  input: Schema.optionalKey(Schema.Number),
  cacheRead: Schema.optionalKey(Schema.Number),
  /** 缓存写入单价(美元 / 1M tokens,如 opencode / pi / omp)。 */
  cacheWrite: Schema.optionalKey(Schema.Number),
  output: Schema.optionalKey(Schema.Number),
  /** 组合模型(如 Devin Fusion)的副模型是否免费。 */
  sidekickFree: Schema.optionalKey(Schema.Boolean),
  /** 组合模型(如 Devin Fusion)的副模型单价(美元 / 1M tokens)。 */
  sidekick: Schema.optionalKey(ModelTokenRates),
  /** 积分/额度消耗倍率(如 Kiro 的 `1.3x Credit`)。 */
  multiplier: Schema.optionalKey(Schema.Number),
  /** 倍率单位(如 `"Credit"`)。 */
  multiplierUnit: Schema.optionalKey(Schema.String),
});
export type ModelPricing = typeof ModelPricing.Type;

export const AgentModel = Schema.Struct({
  /** 原样回传给 agent;界面只当不透明字符串用。 */
  id: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** 选择器里的分组名(显示用):agent 自己的分组选项,或服务端按 Provider 的规则推断;没有就不分组。 */
  group: Schema.optionalKey(Schema.String),
  /**
   * 这个模型是"主模型 + 副模型"的组合(Devin 的 Fusion),`main` / `sidekick` 是两边的显示名(带强度)。
   * 由服务端按 Provider 的规则读取时算出来,不存库;选择器和设置据此把同一个 Provider 的所有组合折成一项。
   */
  fusion: Schema.optionalKey(Schema.Struct({ main: Schema.String, sidekick: Schema.String })),
  /** 这个模型在当前账号下免费(不另计费):读取模型时由 Provider 自己的命令问出来,问不出来就没有这个字段。 */
  free: Schema.optionalKey(Schema.Boolean),
  /** 这个模型不含在订阅额度里、单独计费(grok 2.0 的第三方模型):服务端按 Provider 规则在读取时标记,不存库。 */
  extraCost: Schema.optionalKey(Schema.Boolean),
  /** Provider 上报的价格档位和每百万 token 单价(读取模型时顺带问出来,按当前账号套餐算)。 */
  pricing: Schema.optionalKey(ModelPricing),
  /**
   * 这个模型吃订阅额度的快慢(opencode Go:所有付费模型共用一份额度,这是相对参考,不是这个模型自己的额度)。
   * `requestsPer5h` 是按典型 agent 请求估的 5 小时窗口请求数(Go 档);读取模型时问出来,问不出来就没有这个字段。
   */
  allowance: Schema.optionalKey(ModelAllowance),
  /** 用户设置的套餐用不了这个模型:至少要这个套餐(显示名,如 GOAT);没设套餐或能用就没有这个字段。读取时算,不存库。 */
  requiresPlan: Schema.optionalKey(Schema.String),
  /** 合并后的能力:agent 上报 > 用过之后学到的 > 模型库。 */
  capabilities: Schema.optionalKey(ModelCapabilities),
  /** `capabilities` 里有字段来自模型库的估算,不是 agent 自己说的。 */
  capabilitiesEstimated: Schema.optionalKey(Schema.Boolean),
  /** 其中哪些字段是估算的(`capabilities` 的键);界面据此区分"agent 说没有"和"模型库说没有"。 */
  estimatedFields: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type AgentModel = typeof AgentModel.Type;

/** agent 的协议:acp(任意 ACP agent)或 pi(pi 的 RPC 模式)。 */
export const AgentKind = Schema.Literals(["acp", "pi"]);
export type AgentKind = typeof AgentKind.Type;

/** Provider 实例的来源:`builtin` 内置预设(默认槽或额外实例)、`registry` ACP Registry 装的、`command` 本地命令。 */
export const AgentSource = Schema.Literals(["builtin", "registry", "command"]);
export type AgentSource = typeof AgentSource.Type;

/**
 * 账号配置目录的隔离方式:
 * - `default`: 沿用系统默认配置目录(不注入隔离环境变量);
 * - `managed`: 由 zulv 在 `<ZULV_HOME>/profiles/<agentId>` 下自动管理隔离目录(删实例时一并清理);
 * - `custom`:  指向用户已有的独立目录(如 `~/.claude-work`),删实例时不动目录。
 */
export const AgentProfileMode = Schema.Literals(["default", "managed", "custom"]);
export type AgentProfileMode = typeof AgentProfileMode.Type;

export const AgentProfile = Schema.Struct({
  mode: AgentProfileMode,
  /** `mode === "custom"` 时的目录路径(可含 `~`);其余模式不写。 */
  path: Schema.optionalKey(Schema.String),
  /** 是否从系统默认配置目录共享白名单配置(如 skills、规则、设置),仅隔离账号凭据。 */
  shareConfig: Schema.optionalKey(Schema.Boolean),
});
export type AgentProfile = typeof AgentProfile.Type;

export const AgentProfileView = Schema.Struct({
  mode: AgentProfileMode,
  path: Schema.optionalKey(Schema.String),
  /** 实际生效的绝对目录路径(`managed` 或 `custom` 才有),供设置页展示。 */
  resolvedPath: Schema.optionalKey(Schema.String),
  shareConfig: Schema.optionalKey(Schema.Boolean),
});
export type AgentProfileView = typeof AgentProfileView.Type;

/** 这个 Provider 是否支持由 zulv 自动做账号目录隔离(由服务端按预设/Registry 声明)。 */
export const AgentIsolationInfo = Schema.Struct({
  supported: Schema.Boolean,
  /** 是否支持"共享默认配置、仅隔离账号"模式。 */
  canShareConfig: Schema.Boolean,
  /** 主隔离环境变量名(如 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`),便于展示与排查。 */
  envVar: Schema.optionalKey(Schema.String),
  /** 系统默认配置目录展示(如 `~/.claude`、`~/.codex`)。 */
  defaultDir: Schema.optionalKey(Schema.String),
  /** 能从账号 JSON 直接建实例(`importAgentAccounts`)。 */
  canImportAccounts: Schema.optionalKey(Schema.Boolean),
});
export type AgentIsolationInfo = typeof AgentIsolationInfo.Type;

/** 批量导入账号的结果。`problem` 是整份 JSON 就不能用;其余按 JSON 里的顺序一条一个。 */
export const AgentAccountImport = Schema.Struct({
  problem: Schema.optionalKey(Schema.Literals(["json", "empty", "tooMany", "notInstalled"])),
  accounts: Schema.Array(
    Schema.Struct({
      status: Schema.Literals(["imported", "duplicate", "unsupported", "failed"]),
      agentId: Schema.optionalKey(Schema.String),
      email: Schema.optionalKey(Schema.String),
      /** 失败原因,CLI 的原话。 */
      detail: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type AgentAccountImport = typeof AgentAccountImport.Type;

/** 安装进度:下载时有已收到的字节和(服务端给了才有的)总大小;npm 装包只有阶段。 */
export const AgentInstallProgress = Schema.Struct({
  phase: Schema.Literals(["downloading", "extracting", "installing", "verifying"]),
  received: Schema.Number,
  total: Schema.optionalKey(Schema.Number),
});
export type AgentInstallProgress = typeof AgentInstallProgress.Type;

/** ACP Registry 里的一个 agent(索引里的每一条;zulv 装得了的是 npx 分发或带 sha256 的预编译包,其余 `supported` 为 false;zulv 明确不支持的条目(如已归档)也标 false 并在 `unavailable` 里给原因)。 */
export const AcpRegistryAgent = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  website: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(Schema.String),
  /** npm 包名和版本,装之前给用户看(预编译分发是 Registry id 和版本)。 */
  package: Schema.String,
  /** 分发方式;旧服务端不带,当作 npx。 */
  distribution: Schema.optionalKey(Schema.Literals(["npx", "binary", "uvx"])),
  /** 预编译分发:服务端的 PATH 里已经有同名命令(Registry 给的启动参数照用);界面添加前让用户选用哪个。 */
  local: Schema.optionalKey(Schema.Struct({ command: Schema.String, path: Schema.String })),
  /** 预编译包没有 sha256 校验和,装的时候只能信 https 下载。 */
  noChecksum: Schema.optionalKey(Schema.Boolean),
  /** false = 索引里有,但 zulv 现在还装不了(分发方式没适配、没有校验和、没有这个平台的包),只列出来。 */
  supported: Schema.optionalKey(Schema.Boolean),
  /** 预编译分发:这台服务端要从哪个域名下载,装之前给用户看。 */
  downloadHost: Schema.optionalKey(Schema.String),
  /** 这一个现在装不了的原因(英文兜底);能装是没有这个字段。 */
  unavailable: Schema.optionalKey(Schema.String),
  /** 亲自验证过能加进来;false 的界面默认折叠。旧服务端不带,当作已验证。 */
  verified: Schema.optionalKey(Schema.Boolean),
  /** 是否支持自动账号目录隔离(例如 github-copilot-cli 支持 COPILOT_HOME + GH_CONFIG_DIR)。 */
  isolation: Schema.optionalKey(AgentIsolationInfo),
});
export type AcpRegistryAgent = typeof AcpRegistryAgent.Type;

export const AcpRegistrySearchResult = Schema.Struct({
  agents: Schema.Array(AcpRegistryAgent),
  /** 本次搜索(去掉内置预设后)匹配到的总数,不受 `limit` 截断。 */
  total: Schema.optionalKey(Schema.Number),
  /** 现在装不了的原因(英文兜底):服务端没有 npm、Windows 等。能装是没有这个字段。 */
  unavailable: Schema.optionalKey(Schema.String),
});
export type AcpRegistrySearchResult = typeof AcpRegistrySearchResult.Type;

/** 添加 Registry agent 用哪份程序:`download` 由 zulv 下载安装(默认),`local` 用服务端 PATH 里已有的(只有预编译分发的条目)。 */
export const AcpRegistrySource = Schema.Literals(["download", "local"]);
export type AcpRegistrySource = typeof AcpRegistrySource.Type;

export const AcpRegistryPrepareResult = Schema.Struct({
  registryId: Schema.String,
  version: Schema.String,
  package: Schema.String,
  source: Schema.optionalKey(AcpRegistrySource),
});
export type AcpRegistryPrepareResult = typeof AcpRegistryPrepareResult.Type;

/** 环境变量:名字到值。 */
export const AgentEnv = Schema.Record(Schema.String, Schema.String);
export type AgentEnv = typeof AgentEnv.Type;

/**
 * 权限范围。注意 `write` 意味着 agent 能在本机执行命令(发消息、批准工具调用都在其中);
 * `terminal` 是直接给一个 shell;`admin` 管理项目、设备配对和诊断。
 */
export const Scope = Schema.Literals(["read", "write", "terminal", "admin"]);
export type Scope = typeof Scope.Type;
export const ALL_SCOPES: ReadonlyArray<Scope> = ["read", "write", "terminal", "admin"];

export const PairingInfo = Schema.Struct({ code: Schema.String, expiresAt: Schema.String });
export type PairingInfo = typeof PairingInfo.Type;

export const AuthSessionInfo = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  scopes: Schema.Array(Scope),
  createdAt: Schema.String,
  lastSeenAt: Schema.NullOr(Schema.String),
  /** 是不是发出这次请求的会话。 */
  current: Schema.Boolean,
});
export type AuthSessionInfo = typeof AuthSessionInfo.Type;

/** 超过这么多天没有活动的对话自动收纳;0 = 关闭。 */
export const AutoSettleDays = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 365 })),
);
export const DEFAULT_AUTO_SETTLE_DAYS = 7;

/** 删线程时保留下来的 worktree,干净又已合并、闲置超过这么多天就自动删掉;0 = 关闭。 */
export const WorktreeCleanupDays = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 365 })),
);
export const DEFAULT_WORKTREE_CLEANUP_DAYS = 0;

/**
 * 回复文本怎么推给客户端。realtime:边生成边推(每 50ms 合并一次);
 * paragraph:只在 Markdown 块写完时推(段落、列表项、闭合的代码块),最多每 400ms 一次,
 * 停顿超过 800ms 就把已有的全部放出来。
 */
export const ResponseStreaming = Schema.Literals(["realtime", "paragraph"]);
export type ResponseStreaming = typeof ResponseStreaming.Type;
export const DEFAULT_RESPONSE_STREAMING: ResponseStreaming = "realtime"; // realtime ｜ paragraph

/**
 * 上下文用量达到这个百分比时,对不会自己压缩的 Provider 由 zulv 自动压缩(回合结束后立刻进行);0 = 关闭。
 * 会自己压缩的 Provider(Claude Code、Codex、pi)不受影响。
 */
export const AutoCompactPercent = Schema.Number.pipe(
  Schema.check(
    Schema.isInt(),
    Schema.makeFilter((n: number) => n === 0 || (n >= 50 && n <= 95), {
      expected: "0, or an integer between 50 and 95",
    }),
  ),
);
export const DEFAULT_AUTO_COMPACT_PERCENT = 85;

/**
 * agent 能不能通过 zulv 的 MCP 控制内置浏览器(`browser_*` 工具):off 不能;local(默认)只能打开本机和局域网地址
 * (防止提示注入把 agent 带到用户已登录的网站);any 不限。用户自己在标签页里导航不受影响。
 */
export const BrowserAgentMode = Schema.Literals(["off", "local", "any"]);
export type BrowserAgentMode = typeof BrowserAgentMode.Type;
export const DEFAULT_BROWSER_AGENT: BrowserAgentMode = "local";
export const DEFAULT_PROMPT_SUGGESTIONS = true;
export const DEFAULT_KEEP_AWAKE = true;

export const ServerSettings = Schema.Struct({
  autoSettleDays: AutoSettleDays,
  worktreeCleanupDays: WorktreeCleanupDays,
  responseStreaming: ResponseStreaming,
  autoCompactPercent: AutoCompactPercent,
  browserAgent: BrowserAgentMode,
  /** 一轮结束后在输入框里显示 agent 预测的下一条消息(目前只有 Claude Code 会给);默认开。关掉后新会话不再向 agent 声明这个能力。 */
  promptSuggestions: Schema.Boolean,
  /** 有回合在跑时阻止电脑闲置睡眠(只在 macOS 上生效,屏幕照常熄灭);默认开。 */
  keepAwake: Schema.Boolean,
});
export type ServerSettings = typeof ServerSettings.Type;

export const AttemptSummary = Schema.Struct({
  /** 相对创建起点的改动统计(含未提交);worktree 还没建好、读不出来为 null。 */
  stats: Schema.NullOr(
    Schema.Struct({
      files: Schema.Number,
      additions: Schema.Number,
      deletions: Schema.Number,
      /** worktree 的分支比起点多出的提交数。 */
      commits: Schema.Number,
    }),
  ),
  /** agent 最近一次完整回复的开头(给对比用);还没有回复为 null。 */
  lastReply: Schema.NullOr(Schema.String),
});
export type AttemptSummary = typeof AttemptSummary.Type;

export const MergeStrategy = Schema.Literals(["merge", "squash", "ff"]);
export type MergeStrategy = typeof MergeStrategy.Type;

const GitPath = Schema.String.check(Schema.isMaxLength(4096));
const GitPaths = Schema.Array(GitPath).check(Schema.isMaxLength(5000));

const TerminalSize = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 500 })),
);

/**
 * 线程里的一个终端。id 由客户端定(`term-1`、`term-2`…),服务端只负责按 (线程, id) 找到或新开 pty;
 * 不带 id 的请求就是 `DEFAULT_TERMINAL_ID`。
 */
export const TerminalId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
);
export const DEFAULT_TERMINAL_ID = "term-1";
/** 一个线程同时最多开着的终端数。 */
export const MAX_TERMINALS_PER_THREAD = 16;

/** 终端输出流。offset 是已产生的字符总数(UTF-16),断线重连靠它续传,不丢不重。 */
export const TerminalStreamItem = Schema.Union([
  /** 重连时游标太旧或第一次订阅:客户端清屏后写入 data,之后从 offset 续传。 */
  Schema.Struct({ kind: Schema.Literal("snapshot"), offset: Schema.Number, data: Schema.String }),
  /** `offset` 是这段 data 起点的偏移。 */
  Schema.Struct({ kind: Schema.Literal("output"), offset: Schema.Number, data: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("exit"),
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.Number),
  }),
  /**
   * 前台进程变了:`label` 是正在跑的命令名(shell 自己在前台时为 null,界面显示"终端 N")。
   * 订阅时先发一次当前值,之后变了才发。
   */
  Schema.Struct({ kind: Schema.Literal("activity"), label: Schema.NullOr(Schema.String) }),
]);
export type TerminalStreamItem = typeof TerminalStreamItem.Type;

/** 服务端这台电脑上能用来打开线程目录的应用(编辑器、文件管理器、终端)。 */
export const EditorInfo = Schema.Struct({
  id: Schema.String,
  /** 产品名(文件管理器为空,界面按 `fileManager` 翻译)。 */
  label: Schema.String,
  kind: Schema.Literals(["editor", "file-manager", "terminal"]),
  /** 应用自己的图标(PNG data URL,macOS 上从 .app 里取);没有就是 null,界面用通用图标。 */
  icon: Schema.NullOr(Schema.String),
  fileManager: Schema.optionalKey(Schema.Literals(["finder", "explorer", "files"])),
});
export type EditorInfo = typeof EditorInfo.Type;

export const TerminalInfo = Schema.Struct({
  terminalId: Schema.String,
  /** 前台在跑的命令名;shell 自己在前台时为 null。 */
  label: Schema.NullOr(Schema.String),
  pid: Schema.Number,
  cols: Schema.Number,
  rows: Schema.Number,
  exited: Schema.NullOr(
    Schema.Struct({ exitCode: Schema.NullOr(Schema.Number), signal: Schema.NullOr(Schema.Number) }),
  ),
});
export type TerminalInfo = typeof TerminalInfo.Type;

/** 线程 agent 启动的一个进程(agent 跑的一条命令,前台的长命令或留在后台的服务),对话详情卡片里列出。 */
export const AgentProcess = Schema.Struct({
  pid: Schema.Number,
  /** 显示用的命令(shell 的 `-c` 脚本,解开 agent 的包装,只留第一行)。 */
  command: Schema.String,
  /** 已经运行了多少秒。 */
  elapsedSeconds: Schema.Number,
});
export type AgentProcess = typeof AgentProcess.Type;

/**
 * 线程里检测到的一个本机服务(开发服务器之类):线程的终端或 agent 起的进程在监听的 TCP 端口,
 * 或者终端输出里出现过、眼下确实有人在监听的 `http://localhost:端口` 地址。
 */
export const ThreadPort = Schema.Struct({
  port: Schema.Number,
  /** 监听的地址(`127.0.0.1`、`::1`、`*` 等);只从终端输出里认出来的是地址里的主机名。 */
  host: Schema.String,
  /** 监听这个端口的进程;只从终端输出里认出来(或平台查不到进程)时是 null。 */
  pid: Schema.NullOr(Schema.Number),
  /** 进程名(`node`、`python3`)。 */
  process: Schema.NullOr(Schema.String),
  /** 打开用的地址:终端输出里有就用它(带路径),否则 `http://localhost:端口/`。 */
  url: Schema.String,
  /** 第一次检测到的时间(毫秒时间戳)。 */
  firstSeenAt: Schema.Number,
});
export type ThreadPort = typeof ThreadPort.Type;

/** 浏览器宿主(桌面版页面)能做的事:截图(跨源 iframe 做不到)、发可信的鼠标键盘事件。 */
export const BrowserHostCapability = Schema.Literals(["screenshot", "input"]);
export type BrowserHostCapability = typeof BrowserHostCapability.Type;

/** agent 能对浏览器做的操作(MCP 的 `browser_*` 工具,`browser_list_ports` 在服务端自己做)。 */
export const BrowserOp = Schema.Literals([
  "open",
  "navigate",
  "snapshot",
  "screenshot",
  "click",
  "type",
  "press",
  "scroll",
  "wait",
  "console",
  "evaluate",
  "resize",
]);
export type BrowserOp = typeof BrowserOp.Type;

/**
 * `subscribeBrowserHost` 的推送:服务端交给这个宿主执行的一条命令(都是操作线程里 agent 自己的那个标签页)。
 * `policy` 是此刻的 `browserAgent` 设置,宿主在执行前再核对一遍当前页面的地址。
 * 宿主用 `respondBrowserCommand` 回结果,超时(30 秒)没回就当失败。
 */
export const BrowserHostItem = Schema.Struct({
  kind: Schema.Literal("browserCommand"),
  requestId: Schema.String,
  threadId: Schema.String,
  op: BrowserOp,
  args: Schema.Record(Schema.String, Schema.Unknown),
  policy: Schema.Literals(["local", "any"]),
});
export type BrowserHostItem = typeof BrowserHostItem.Type;

/** `subscribePorts` 的推送:每次变化推一份完整列表(按端口排)。 */
export const PortStreamItem = Schema.Struct({
  kind: Schema.Literal("ports"),
  ports: Schema.Array(ThreadPort),
});
export type PortStreamItem = typeof PortStreamItem.Type;

export const AgentQuotaStatus = Schema.Literals(["ok", "unsupported", "unauthenticated", "error"]);
export type AgentQuotaStatus = typeof AgentQuotaStatus.Type;

export const AgentQuotaAccountType = Schema.Literals(["subscription", "apiKey", "unknown"]);
export type AgentQuotaAccountType = typeof AgentQuotaAccountType.Type;

/** 窗口的含义(界面按它选名字,不靠时长猜):opencode 的 Go 订阅三个窗口和 Console 预算、Grok 的按需用量、Command Code 的月度额度、Antigravity 的 Gemini 与 Claude/GPT 两组额度、Copilot 的高级请求 / AI credits / 补全额度、ClinePass 的 5 小时 / 每周 / 每月、Kimi 与 MiniMax 的 5 小时 / 每周、GLM Coding Plan 的 5 小时 / 每周 / 每月、Factory 的 5 小时 / 每周 / 每月、Claude 的 5 小时 / 每周 / 各模型每周(`label` 是模型名)/ 额外用量。 */
export const QuotaWindowId = Schema.Literals([
  "goRolling",
  "goWeekly",
  "goMonthly",
  "monthly",
  "budget",
  "onDemand",
  "antigravityGeminiRolling",
  "antigravityGeminiWeekly",
  "antigravityThirdPartyRolling",
  "antigravityThirdPartyWeekly",
  "copilotPremium",
  "copilotChat",
  "copilotCompletions",
  "clineFiveHour",
  "clineWeekly",
  "clineMonthly",
  "kimiFiveHour",
  "kimiWeekly",
  "kimiMonthTotal",
  "kimiMonthCode",
  "minimaxFiveHour",
  "minimaxWeekly",
  "glmFiveHour",
  "glmWeekly",
  "glmMonthly",
  "qoderPlan",
  "qoderAddon",
  "factoryFiveHour",
  "factoryWeekly",
  "factoryMonthly",
  "factoryCoreFiveHour",
  "factoryCoreWeekly",
  "factoryCoreMonthly",
  "claudeFiveHour",
  "claudeWeekly",
  "claudeModelWeekly",
  "claudeExtraUsage",
  "ompPassFiveHour",
  "ompPassWeekly",
  "ompPassMedia",
]);
export type QuotaWindowId = typeof QuotaWindowId.Type;

/** 预算的口径(opencode Console 的月度花费上限)。 */
export const QuotaBudgetInfo = Schema.Struct({
  /** each:每位成员各自一份上限;combined:所有人的花费合在一起算一份。 */
  scope: Schema.Literals(["each", "combined"]),
  /** set:所列模型的花费合计;model:每个模型单独限额。 */
  per: Schema.Literals(["set", "model"]),
  /** all:所有模型和计费服务;models:只算下面列出的(模型、供应商或价格筛出来的)。 */
  coverage: Schema.Literals(["all", "models"]),
  /** 工作区里所有人共用,用完所有人都暂停。 */
  shared: Schema.Boolean,
  /** 模型是逐个按名字挑的(不是按供应商或价格筛的)。 */
  picked: Schema.Boolean,
  vendors: Schema.Array(Schema.String),
  /** 输入价(美元 / 百万 token)不低于这个的模型才算;没有这条筛选就是 null。 */
  inputPriceAtLeast: Schema.NullOr(Schema.Number),
  /** 预算覆盖的模型和各自的花费(美元;不知道是 null)。 */
  models: Schema.Array(Schema.Struct({ name: Schema.String, spent: Schema.NullOr(Schema.Number) })),
});
export type QuotaBudgetInfo = typeof QuotaBudgetInfo.Type;

export const QuotaWindow = Schema.Struct({
  usedPercent: Schema.Number,
  windowDurationMins: Schema.NullOr(Schema.Number),
  resetsAt: Schema.NullOr(Schema.Number),
  /** 到期时间(Unix 秒,失效不重置的额度,如赠送点数);界面优先于 resetsAt 显示。 */
  expiresAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  // 按数量计的额度(如 Kiro 的 credits、opencode 的美元预算):已用和总量;只给百分比的(Codex)不写
  used: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  limit: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  id: Schema.optionalKey(QuotaWindowId),
  /** `used` / `limit` 的单位:usd 是美元;不写是"点数"。 */
  unit: Schema.optionalKey(Schema.Literal("usd")),
  /** 已经被限流(用到上限)。 */
  limited: Schema.optionalKey(Schema.Boolean),
  /** 套餐之外的点数池(Kiro 的赠送点数、加购包):不是限制,是主窗口用完后还能接着用的量,各池可以相加。 */
  bonus: Schema.optionalKey(Schema.Boolean),
  budget: Schema.optionalKey(QuotaBudgetInfo),
  /** 共用这份额度的模型(显示名;Antigravity 按模型组计额度)。 */
  models: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type QuotaWindow = typeof QuotaWindow.Type;

export const QuotaCredits = Schema.Struct({
  hasCredits: Schema.Boolean,
  unlimited: Schema.Boolean,
  /** 已经格式化好的数字(`$0.4679`、`¥110.00`、`9.85 credits`),界面原样显示。 */
  balance: Schema.NullOr(Schema.String),
  /** `balance` 是钱还是点数:money 记「余额」,不写(点数/credits)记「点数」。 */
  kind: Schema.optionalKey(Schema.Literals(["money", "credits"])),
});
export type QuotaCredits = typeof QuotaCredits.Type;

/** 每日签到(CodeBuddy 国内版):签到活动开着才有。 */
export const QuotaCheckin = Schema.Struct({
  checkedInToday: Schema.Boolean,
  streakDays: Schema.Number,
  /** 每次签到的基础点数。 */
  dailyCredit: Schema.Number,
  /** 今天已经领到的点数。 */
  todayCredit: Schema.Number,
});
export type QuotaCheckin = typeof QuotaCheckin.Type;

export const AgentQuotaSnapshot = Schema.Struct({
  agentId: Schema.String,
  provider: Schema.String,
  status: AgentQuotaStatus,
  accountType: AgentQuotaAccountType,
  planType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  primary: Schema.optionalKey(Schema.NullOr(QuotaWindow)),
  secondary: Schema.optionalKey(Schema.NullOr(QuotaWindow)),
  /** 主、次窗口之外的其他窗口(opencode 的月度窗口和各条预算)。 */
  extra: Schema.optionalKey(Schema.Array(QuotaWindow)),
  /** 额度所属的工作区(opencode Console):名字和用量页面的地址。 */
  workspace: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String), url: Schema.String })),
  ),
  credits: Schema.optionalKey(Schema.NullOr(QuotaCredits)),
  ordinaryUsageAllowed: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  checkin: Schema.optionalKey(QuotaCheckin),
  checkedAt: Schema.Number,
  message: Schema.optionalKey(Schema.String),
});
export type AgentQuotaSnapshot = typeof AgentQuotaSnapshot.Type;

/** 成本高的取数方式:terminalScreen = 在后台启动 agent 的终端界面、读它显示的用量面板。 */
export const QuotaMethod = Schema.Literals(["terminalScreen"]);
export type QuotaMethod = typeof QuotaMethod.Type;

export const AgentQuotaTargetList = Schema.Struct({
  /** 轻量的:界面打开时自动逐个查。 */
  agentIds: Schema.Array(Schema.String),
  /** 成本高的:不自动查,界面单独列出、说明取数方式,用户手动点才查。 */
  heavy: Schema.Array(Schema.Struct({ agentId: Schema.String, method: QuotaMethod })),
});
export type AgentQuotaTargetList = typeof AgentQuotaTargetList.Type;

/** 一次签到的结果:claimed = 这次领到了;already = 今天已经签过(正常结果,接口幂等)。失败走 RPC 错误。 */
export const AgentCheckinResult = Schema.Struct({
  agentId: Schema.String,
  outcome: Schema.Literals(["claimed", "already"]),
  /** 这次领到的点数;已签过是 0。 */
  credit: Schema.Number,
});
export type AgentCheckinResult = typeof AgentCheckinResult.Type;

export const AgentQuotaList = Schema.Struct({
  quotas: Schema.Array(AgentQuotaSnapshot),
});
export type AgentQuotaList = typeof AgentQuotaList.Type;

/**
 * Provider 的版本检查结果:latest = 已是最新(或比来源上的还新);outdated = 有更新版本;unknown = 缺一边的版本,或两边的写法没法比较。
 */
export const AgentVersionStatus = Schema.Literals(["latest", "outdated", "unknown"]);
export type AgentVersionStatus = typeof AgentVersionStatus.Type;
/** 最新版本的来源:npm 的 latest 标签,或 ACP Registry 里的条目。 */
export const AgentVersionSource = Schema.Literals(["npm", "registry"]);
export type AgentVersionSource = typeof AgentVersionSource.Type;
/** ACP 适配器包(claude-agent-acp、codex-acp):和背后的 agent 分开发布、分开升级,所以各有各的当前版本和最新版本。 */
export const AgentVersionAdapter = Schema.Struct({
  /** npm 包名。 */
  package: Schema.String,
  /** agent 握手时报的适配器版本;没装或读不出来是 null。 */
  current: Schema.NullOr(Schema.String),
  latest: Schema.NullOr(Schema.String),
  status: AgentVersionStatus,
  /** 查最新版本失败的原因(英文兜底)。 */
  message: Schema.optionalKey(Schema.String),
});
export type AgentVersionAdapter = typeof AgentVersionAdapter.Type;
/**
 * 一键升级核对过的 Provider 由一到两个包组成:acp = ACP 适配器,cli = 命令行程序(Claude Code、Codex 是
 * 适配器背后的那个;omp、Kiro 这类自己说 ACP 的,agent 启动的就是它)。
 */
export const AgentPackageRole = Schema.Literals(["acp", "cli"]);
export type AgentPackageRole = typeof AgentPackageRole.Type;
/**
 * 这份安装是怎么装的,决定怎么升级:managed = zulv 装的;native = 官方安装器(`claude update`);
 * npm = npm 全局(含 nvm、mise 的 Node);homebrew = Homebrew;manual = zulv 不替你升级(pnpm、bun、volta、nix 等)。
 */
export const AgentPackageMethod = Schema.Literals([
  "managed",
  "native",
  "npm",
  "homebrew",
  "manual",
]);
export type AgentPackageMethod = typeof AgentPackageMethod.Type;
export const AgentVersionPackage = Schema.Struct({
  id: AgentPackageRole,
  /** npm 包名;不发 npm 的(只有官方安装器,如 kiro-cli、fx)是程序名。 */
  package: Schema.String,
  /** 产品名(Claude Code、Codex、Kiro),界面拼 "Codex CLI"、"内置 Codex 0.178.0"。 */
  product: Schema.String,
  /** CLI 才有:设了这个环境变量,会话才改用这份 CLI(`CLAUDE_CODE_EXECUTABLE`、`CODEX_PATH`)。 */
  executableEnv: Schema.optionalKey(Schema.String),
  /** 找到的可执行文件(绝对路径);没找到是 null。 */
  path: Schema.NullOr(Schema.String),
  /** 同一份安装的标识:几个实例共用同一份时,界面按它去重计数。 */
  key: Schema.String,
  current: Schema.NullOr(Schema.String),
  latest: Schema.NullOr(Schema.String),
  status: AgentVersionStatus,
  /** 查最新版本失败的原因(英文兜底)。 */
  message: Schema.optionalKey(Schema.String),
  method: AgentPackageMethod,
  /** 一键升级会跑的命令(展示用);`manual` 时是建议你自己跑的命令,认不出来就没有。 */
  command: Schema.optionalKey(Schema.String),
  /** 现在能不能一键升级:有新版本、装着、开着、zulv 认得这种安装方式。 */
  canUpgrade: Schema.Boolean,
  /** 服务端正在升级这份安装。 */
  upgrading: Schema.Boolean,
  /** zulv 的会话用的就是这一份(CLI 只有被 `executableEnv` 指定时才是)。 */
  inUse: Schema.Boolean,
  /** ACP 适配器自带的那份 CLI 的版本(CLI 没被指定时会话用的就是它)。 */
  bundled: Schema.optionalKey(Schema.String),
});
export type AgentVersionPackage = typeof AgentVersionPackage.Type;
export const AgentVersionEntry = Schema.Struct({
  agentId: Schema.String,
  /**
   * 正在用的版本;没装、没检查过或读不出来就是 null。ACP 适配器背后有自己的程序(Claude Code、Codex CLI)时,
   * 这是那个程序的版本,不是 agent 握手报的适配器版本。
   */
  current: Schema.NullOr(Schema.String),
  /** agent 原样报的版本(如 Junie 的 `26.12.1 (4289.3)`);只在和用来比较的 `current` 写法不同时才有,界面优先显示它。 */
  currentLabel: Schema.optionalKey(Schema.String),
  /** agent 走 ACP 适配器时,适配器包自己的版本;没有适配器的 Provider 没有这个字段。 */
  adapter: Schema.optionalKey(AgentVersionAdapter),
  /** 来源上的最新版本;没有来源(自定义命令等)或查不到就是 null。 */
  latest: Schema.NullOr(Schema.String),
  /** agent 本体或适配器任何一个有新版本就是 `outdated`。 */
  status: AgentVersionStatus,
  /** 没有最新版本来源的 Provider 没有这个字段。 */
  source: Schema.optionalKey(AgentVersionSource),
  /** 查最新版本失败的原因(英文兜底)。 */
  message: Schema.optionalKey(Schema.String),
  /** 一键升级核对过的 Provider 才有:各个包分别的版本和升级方式;有新版本时 `status` 跟着它们走。 */
  packages: Schema.optionalKey(Schema.Array(AgentVersionPackage)),
});
export type AgentVersionEntry = typeof AgentVersionEntry.Type;
export const AgentVersionList = Schema.Struct({
  versions: Schema.Array(AgentVersionEntry),
  /** 这次检查的时间(毫秒)。 */
  checkedAt: Schema.Number,
});
export type AgentVersionList = typeof AgentVersionList.Type;
/** Provider 在应用内登录的方式(ACP 的 authMethods):agent 自己完成、在终端里跑它的登录命令、或填环境变量。 */
export const AgentAuthMethod = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  type: Schema.Literals(["agent", "terminal", "env_var"]),
  /** `env_var` 方法要填的环境变量(去 Provider 的"环境变量"里设)。 */
  envVars: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        label: Schema.String,
        secret: Schema.Boolean,
        optional: Schema.Boolean,
      }),
    ),
  ),
  /** `env_var` 方法给的获取凭据的页面(https)。 */
  link: Schema.optionalKey(Schema.String),
});
export type AgentAuthMethod = typeof AgentAuthMethod.Type;

/** 登录过程中需要用户参与的事:浏览器里确认一个链接、或在终端里操作。 */
export const AgentAuthInteraction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("browser"),
    id: Schema.String,
    /** http(s) 链接;只有用户点"继续"才会打开。 */
    url: Schema.String,
    message: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("terminal"),
    id: Schema.String,
    /** 最近的输出(尾部);`outputOffset` 是 `output` 末尾对应的已产生字符总数,客户端据此只写没写过的部分。 */
    output: Schema.String,
    outputOffset: Schema.Number,
  }),
]);
export type AgentAuthInteraction = typeof AgentAuthInteraction.Type;

export const AgentAuthPhase = Schema.Literals([
  "idle",
  "starting",
  "waiting",
  "verifying",
  "succeeded",
  "failed",
  "cancelled",
]);
export type AgentAuthPhase = typeof AgentAuthPhase.Type;

export const AgentAuthState = Schema.Struct({
  agentId: Schema.String,
  /** 只有 ACP Provider 能在应用内登录(pi 等没有)。 */
  supported: Schema.Boolean,
  phase: AgentAuthPhase,
  flowId: Schema.NullOr(Schema.String),
  /** 失败原因或进度说明(英文兜底)。 */
  message: Schema.NullOr(Schema.String),
  methods: Schema.Array(AgentAuthMethod),
  canLogout: Schema.Boolean,
  interaction: Schema.NullOr(AgentAuthInteraction),
});
export type AgentAuthState = typeof AgentAuthState.Type;

export const AgentAuthResponse = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("browser"),
    action: Schema.Literals(["accept", "decline"]),
  }),
  Schema.Struct({
    type: Schema.Literal("terminal"),
    data: Schema.optionalKey(Schema.String),
    cols: Schema.optionalKey(TerminalSize),
    rows: Schema.optionalKey(TerminalSize),
  }),
]);
export type AgentAuthResponse = typeof AgentAuthResponse.Type;

export const ClientFrame = Schema.Union([
  Schema.Struct({
    id: Id,
    method: Schema.Literal("hello"),
    params: Schema.Struct({ token: Schema.String }),
  }),
  // 用一次性配对码换一个长期会话;结果里的 sessionToken 之后用 { token } 登录
  Schema.Struct({
    id: Id,
    method: Schema.Literal("hello"),
    params: Schema.Struct({ pairing: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("createPairing"),
    params: Schema.Struct({
      label: Schema.String,
      scopes: Schema.Array(Scope),
      /** 配对码的有效期(秒),默认 300,最长 3600。 */
      ttlSeconds: Schema.optionalKey(Schema.Number),
    }),
  }),
  Schema.Struct({ id: Id, method: Schema.Literal("listAuthSessions") }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("revokeAuthSession"),
    params: Schema.Struct({ sessionId: Schema.String }),
  }),
  Schema.Struct({ id: Id, method: Schema.Literal("listProjects") }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("addProject"),
    params: Schema.Struct({ path: Schema.String }),
  }),
  /** 改项目的服务端设置(worktree 创建后命令、默认工作区模式);只动给定的字段。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("updateProject"),
    params: Schema.Struct({
      projectId: Schema.String,
      worktreeSetup: Schema.optionalKey(Schema.String),
      worktreeCopy: Schema.optionalKey(Schema.String),
      worktreeTeardown: Schema.optionalKey(Schema.String),
      defaultThreadMode: Schema.optionalKey(Schema.Literals(["local", "worktree"])),
      /** 空串 = 清除,回到自动查找。 */
      iconPath: Schema.optionalKey(Schema.String),
    }),
  }),
  /**
   * 从 zulv 里移除项目(目录不动):连同它的线程一起删掉;`discardWorktrees` 时也删掉它的 worktree
   * (包括此前删线程时保留下来的)和 zulv/ 分支。有线程在运行或排队时拒绝;"无项目"不能移除。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("removeProject"),
    params: Schema.Struct({ projectId: Schema.String, discardWorktrees: Schema.Boolean }),
  }),
  /** 列出服务端某个目录下的子目录(添加项目时浏览用);不传 path 就是主目录。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("listDirectory"),
    params: Schema.Struct({ path: Schema.optionalKey(Schema.String) }),
  }),
  /** 项目的图标(favicon 等,服务端在项目目录里找);没有时 dataUrl 为 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getProjectIcon"),
    params: Schema.Struct({ projectId: Schema.String }),
  }),
  /** 服务端的全局设置(自动收纳、回复推送方式);只有 admin 能读写。 */
  Schema.Struct({ id: Id, method: Schema.Literal("getServerSettings") }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("updateServerSettings"),
    params: Schema.Struct({
      autoSettleDays: Schema.optionalKey(AutoSettleDays),
      worktreeCleanupDays: Schema.optionalKey(WorktreeCleanupDays),
      responseStreaming: Schema.optionalKey(ResponseStreaming),
      autoCompactPercent: Schema.optionalKey(AutoCompactPercent),
      browserAgent: Schema.optionalKey(BrowserAgentMode),
      promptSuggestions: Schema.optionalKey(Schema.Boolean),
      keepAwake: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  /** 全局提示词词库。 */
  Schema.Struct({ id: Id, method: Schema.Literal("listPrompts") }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("createPrompt"),
    params: Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      content: Schema.String,
      groupName: Schema.optionalKey(Schema.String),
      tags: Schema.optionalKey(Schema.Array(Schema.String)),
      pinned: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("updatePrompt"),
    params: Schema.Struct({
      id: Schema.String,
      title: Schema.optionalKey(Schema.String),
      content: Schema.optionalKey(Schema.String),
      groupName: Schema.optionalKey(Schema.String),
      tags: Schema.optionalKey(Schema.Array(Schema.String)),
      pinned: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("deletePrompt"),
    params: Schema.Struct({ id: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("recordPromptUse"),
    params: Schema.Struct({ id: Schema.String }),
  }),
  /** 重命名分组（将该分组下的所有提示词批量移到新分组名，若目标名已存在则合并）。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("renamePromptGroup"),
    params: Schema.Struct({ from: Schema.String, to: Schema.String }),
  }),
  /** 解散分组（将该分组下的提示词移回未分组，不删除提示词本身）。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("clearPromptGroup"),
    params: Schema.Struct({ name: Schema.String }),
  }),
  /** 插件(都要 admin):列表含内置的 zulv。改动从下次开启 agent 会话起生效。 */
  Schema.Struct({ id: Id, method: Schema.Literal("listPlugins") }),
  /** 读来源、校验,列出会执行的命令和会连接的地址;返回的 previewId 交给 installPlugin。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("previewPlugin"),
    params: Schema.Struct({ source: PluginSource }),
  }),
  /** 按记下的来源重新读一遍已装的插件(更新);之后同样用 installPlugin 确认。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("previewPluginUpdate"),
    params: Schema.Struct({ name: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("installPlugin"),
    params: Schema.Struct({ previewId: Schema.String }),
  }),
  /** 预览不装了:丢掉暂存的副本。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("discardPluginPreview"),
    params: Schema.Struct({ previewId: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("removePlugin"),
    params: Schema.Struct({ name: Schema.String, deleteData: Schema.Boolean }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setPluginEnabled"),
    params: Schema.Struct({ name: Schema.String, enabled: Schema.Boolean }),
  }),
  /** hook 失败时是否拒绝这条消息(默认放行)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setPluginFailClosed"),
    params: Schema.Struct({ name: Schema.String, failClosed: Schema.Boolean }),
  }),
  /** 插件的 PreToolUse 返回 allow 时是否跳过权限确认(默认不跳过)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setPluginAutoApprove"),
    params: Schema.Struct({ name: Schema.String, autoApprove: Schema.Boolean }),
  }),
  /** 插件最近的 hook 运行记录(新的在前)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("listPluginHookRuns"),
    params: Schema.Struct({ name: Schema.String }),
  }),
  /** 项目覆盖:`enabled` 为 null 是跟随全局开关。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setPluginProject"),
    params: Schema.Struct({
      name: Schema.String,
      projectId: Schema.String,
      enabled: Schema.NullOr(Schema.Boolean),
    }),
  }),
  /** 用户给某个 MCP 服务补的环境变量和请求头(值是明文,可能是密钥)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getPluginServerConfig"),
    params: Schema.Struct({ name: Schema.String, server: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setPluginServerConfig"),
    params: Schema.Struct({
      name: Schema.String,
      server: Schema.String,
      env: Schema.Array(PluginKeyValue).check(Schema.isMaxLength(100)),
      headers: Schema.Array(PluginKeyValue).check(Schema.isMaxLength(100)),
    }),
  }),
  /**
   * 手动添加(`name` 不给)或修改(`name` 是已有的手动服务)一个 MCP 服务。`serverName` 是交给 agent 的名字,
   * `env` / `headers` 存成这个服务的用户配置。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("saveManualMcpServer"),
    params: Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      serverName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32)),
      server: ManualMcpServer,
      env: Schema.Array(PluginKeyValue).check(Schema.isMaxLength(100)),
      headers: Schema.Array(PluginKeyValue).check(Schema.isMaxLength(100)),
    }),
  }),
  /** 确保"无项目"(scratch 项目)存在并返回它;幂等。 */
  Schema.Struct({ id: Id, method: Schema.Literal("openScratchProject") }),
  Schema.Struct({ id: Id, method: Schema.Literal("dispatchCommand"), params: Command }),
  /**
   * 分块上传一个附件(单帧最大 1MB,所以大图要切开):同一个 `uploadId` 的块按 `offset` 顺序发,
   * `last` 为 true 那一块之后返回 Attachment,之前的块返回 null。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("uploadAttachment"),
    params: Schema.Struct({
      uploadId: Schema.String,
      name: Schema.String,
      mimeType: Schema.String,
      offset: Schema.Number,
      /** base64。 */
      data: Schema.String,
      last: Schema.Boolean,
    }),
  }),
  /** 取回图片附件的本体(data URL);文件没了、或不是图片(文件类附件不传本体)是 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAttachment"),
    params: Schema.Struct({ attachmentId: Schema.String }),
  }),
  /** 在服务端把附件复制一份(新 id、还不属于任何线程),换到别的线程发;原来的没了是 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("cloneAttachment"),
    params: Schema.Struct({ attachmentId: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("subscribeShell"),
    params: Schema.Struct({ afterSequence: Schema.optionalKey(Schema.Number) }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("subscribeThread"),
    params: Schema.Struct({
      threadId: Schema.String,
      afterSequence: Schema.optionalKey(Schema.Number),
    }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("unsubscribe"),
    params: Schema.Struct({ sub: Schema.Number }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getWorktreeStatus"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 线程工作目录的 Git 状态(分支、upstream、改动文件、进行中的操作);只读。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getGitStatus"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 一个文件(或未跟踪的目录)的改动:已暂存的、未暂存的、未跟踪的。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getGitFileDiff"),
    params: Schema.Struct({
      threadId: Schema.String,
      path: GitPath,
      /** 已暂存的重命名:原路径。 */
      origPath: Schema.optionalKey(GitPath),
      kind: Schema.Literals(["staged", "unstaged", "untracked"]),
    }),
  }),
  /** 暂存或取消暂存;不给 `paths` 是整个工作目录。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitSetStaged"),
    params: Schema.Struct({
      threadId: Schema.String,
      paths: Schema.optionalKey(GitPaths),
      staged: Schema.Boolean,
    }),
  }),
  /**
   * 对一个文件里的某个 hunk 暂存 / 取消暂存 / 丢弃:`hunk` 是界面上那个 hunk 的 `@@` 行,
   * 和现在的 diff 对不上(文件又变了)就拒绝。丢弃前服务端会留快照。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitApplyHunk"),
    params: Schema.Struct({
      threadId: Schema.String,
      path: GitPath,
      kind: Schema.Literals(["staged", "unstaged"]),
      action: Schema.Literals(["stage", "unstage", "discard"]),
      hunkIndex: Schema.Number.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: 0, maximum: 100000 }),
      ),
      hunk: Schema.String.check(Schema.isMaxLength(500)),
    }),
  }),
  /** 本地线程:切换分支,或新建分支并切过去(worktree 线程的分支由 worktree 管,不能切)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitSwitchBranch"),
    params: Schema.Struct({
      threadId: Schema.String,
      branch: Schema.String.check(Schema.isMaxLength(200)),
      create: Schema.Boolean,
      from: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    }),
  }),
  /** 当前分支的提交历史(分页),可以限定到一个文件。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getGitLog"),
    params: Schema.Struct({
      threadId: Schema.String,
      limit: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 })),
      skip: Schema.Number.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: 0, maximum: 1_000_000 }),
      ),
      path: Schema.optionalKey(GitPath),
    }),
  }),
  /** 一个提交的完整说明和改动。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getGitCommit"),
    params: Schema.Struct({
      threadId: Schema.String,
      sha: Schema.String.check(Schema.isMaxLength(40)),
    }),
  }),
  /** 文件每一行是谁、哪个提交改的。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getGitBlame"),
    params: Schema.Struct({ threadId: Schema.String, path: GitPath }),
  }),
  /** 本地线程:删一个本地分支;没合并的提交会先返回 `notMerged`,确认后带 `force` 再来。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitDeleteBranch"),
    params: Schema.Struct({
      threadId: Schema.String,
      branch: Schema.String.check(Schema.isMaxLength(200)),
      force: Schema.Boolean,
    }),
  }),
  /** 解决一个冲突文件:取我方 / 对方的整个文件,或标记手工改好的为已解决(都会 `git add`)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitResolveConflict"),
    params: Schema.Struct({
      threadId: Schema.String,
      path: GitPath,
      side: Schema.Literals(["ours", "theirs", "mark"]),
    }),
  }),
  /** 对进行中的合并 / 变基 / 拣选 / 回滚:继续、中止、跳过(合并没有跳过)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitOperation"),
    params: Schema.Struct({
      threadId: Schema.String,
      action: Schema.Literals(["continue", "abort", "skip"]),
    }),
  }),
  /** 丢弃改动(不可逆;服务端会先留一份快照)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitDiscard"),
    params: Schema.Struct({
      threadId: Schema.String,
      paths: GitPaths,
      /** unstaged:只丢工作区相对暂存区的改动;all:连暂存的一起丢。 */
      scope: Schema.Literals(["unstaged", "all"]),
    }),
  }),
  /** 提交暂存区;`stageAll` 先把整个工作目录暂存。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitCommit"),
    params: Schema.Struct({
      threadId: Schema.String,
      message: Schema.String.check(Schema.isMaxLength(20_000)),
      stageAll: Schema.Boolean,
    }),
  }),
  /** 用线程的 agent 的便宜模型,按暂存区(没有暂存就按全部改动)起一条提交说明。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("generateCommitMessage"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 联网同步当前分支:fetch、快进式 pull、push(没有 upstream 时顺便建立);从不强推。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("gitSync"),
    params: Schema.Struct({
      threadId: Schema.String,
      action: Schema.Literals(["fetch", "pull", "push"]),
    }),
  }),
  /** 当前分支在 GitHub 上的 PR(用服务端的 `gh`);会联网。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getPullRequest"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 推送当前分支并开一个 PR,返回它的地址。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("createPullRequest"),
    params: Schema.Struct({
      threadId: Schema.String,
      title: Schema.String.check(Schema.isMaxLength(256)),
      body: Schema.String.check(Schema.isMaxLength(60_000)),
      base: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
      draft: Schema.Boolean,
    }),
  }),
  /** 用线程 agent 的便宜模型,按当前分支比 `base` 多出的改动起 PR 的标题和描述。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("generatePullRequestText"),
    params: Schema.Struct({
      threadId: Schema.String,
      base: Schema.String.check(Schema.isMaxLength(200)),
    }),
  }),
  /** 并行方案对比用:一个 worktree 线程的改动统计和 agent 最近一次回复的开头。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAttemptSummary"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 两个 worktree 线程的工作区之间的 diff(`otherThreadId` 相对 `threadId` 多改了什么),并行方案两两比较用。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAttemptsDiff"),
    params: Schema.Struct({ threadId: Schema.String, otherThreadId: Schema.String }),
  }),
  /** 项目里能选作 worktree 基准的分支(本地的和远端的)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("listBranches"),
    params: Schema.Struct({ projectId: Schema.String }),
  }),
  /** 在项目目录里切换分支(新对话页用,那时还没有线程);规则同 `gitSwitchBranch`。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("switchProjectBranch"),
    params: Schema.Struct({
      projectId: Schema.String,
      branch: Schema.String.check(Schema.isMaxLength(200)),
    }),
  }),
  /** worktree 线程:把基准分支合进线程的分支(在 worktree 里做);有冲突就停在合并中。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("updateWorktreeFromBase"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** worktree 线程:把线程的分支合并进基准分支;`cleanup` 时合并后删掉 worktree 和分支(线程留着,下次用会重新建)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("mergeWorktree"),
    params: Schema.Struct({
      threadId: Schema.String,
      strategy: MergeStrategy,
      message: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(20_000))),
      cleanup: Schema.Boolean,
    }),
  }),
  /** worktree 线程:重新复制项目设置里的文件、再跑一次创建后命令(已有的文件不覆盖)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("rerunWorktreeSetup"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 列出服务端管理的所有 worktree(含线程已删除后保留的),用于清理界面。 */
  Schema.Struct({ id: Id, method: Schema.Literal("listWorktrees") }),
  /** worktree 线程的创建进度(建 worktree、复制文件、创建后命令);没在准备、也没有失败记录时为 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getWorktreeSetup"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 每个 worktree 目录占的磁盘(字节,读不出来为 null);要遍历目录,所以和列表分开取。 */
  Schema.Struct({ id: Id, method: Schema.Literal("getWorktreeUsage") }),
  /** zulv 在服务端那台电脑上占的磁盘,按类别细分;要遍历目录,较慢。 */
  Schema.Struct({ id: Id, method: Schema.Literal("getStorageReport") }),
  /** 清理一类可以放心删的数据,返回实际腾出的字节数。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("cleanupStorage"),
    params: Schema.Struct({ action: StorageCleanupAction }),
  }),
  /** 收纳超过 `days` 天的对话里有多少工具调用详情可清。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getOldToolDetails"),
    params: Schema.Struct({ days: ToolDetailAge }),
  }),
  /** 清掉这些详情(命令输出、diff),对话正文保留;不可恢复。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("clearToolDetails"),
    params: Schema.Struct({ days: ToolDetailAge }),
  }),
  /** 把数据库(剔除密钥)和附件打包写到服务端那台电脑的某个目录。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("exportBackup"),
    params: Schema.Struct({ directory: Schema.String }),
  }),
  /** 读入并核对一个备份,下次启动服务端时换上。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("stageRestore"),
    params: Schema.Struct({ path: Schema.String }),
  }),
  Schema.Struct({ id: Id, method: Schema.Literal("cancelRestore") }),
  /** 用量与支出统计(token、估算金额);筛选不给就是全选。 */
  Schema.Struct({ id: Id, method: Schema.Literal("getUsageSummary"), params: UsageSummaryParams }),
  Schema.Struct({ id: Id, method: Schema.Literal("getUsagePatterns"), params: UsageSummaryParams }),
  /** 提示词词云:用户发过的消息里出现的词。 */
  Schema.Struct({ id: Id, method: Schema.Literal("getPromptWords"), params: PromptWordsParams }),
  /** 按点数计费的 Provider 每点折多少美元(库里出现过的和有官方价的)。 */
  Schema.Struct({ id: Id, method: Schema.Literal("getCreditRates"), params: Schema.Struct({}) }),
  /** 改某个 Provider 的每点价格;`usd` 为 null 是恢复官方价。改的是这台服务端上的统计口径,所以要 write。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setCreditRate"),
    params: Schema.Struct({ provider: Schema.String, usd: Schema.NullOr(Schema.Number) }),
  }),
  /** 对话详情里的上下文与用量:整个线程的 token、费用、用时,和缓存的上下文构成。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getThreadStats"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /**
   * 让线程当前的 agent 报一次上下文构成(Claude 的 `/context`,不调模型);不支持、会话没开着或正在跑回合时
   * 返回缓存(可能是 null)。服务端会节流。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("inspectThreadContext"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /**
   * 立刻清理能放心删的保留 worktree:没有线程在用、没有未提交改动、分支上没有别处没有的提交
   * (和"自动清理"同一条规则,不看闲置天数)。有改动或有未合并提交的一个都不动。
   */
  Schema.Struct({ id: Id, method: Schema.Literal("cleanupWorktrees") }),
  /** 删除一个保留的 worktree(目录、分支、base ref);还在被线程使用的会被拒绝。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("removeWorktree"),
    params: Schema.Struct({ path: Schema.String }),
  }),
  // 每个线程可以有多个终端(按 terminalId 区分,不带就是 DEFAULT_TERMINAL_ID):打开已有的就是接回它。
  // 输出走独立的流,不进事件表。
  Schema.Struct({
    id: Id,
    method: Schema.Literal("openTerminal"),
    params: Schema.Struct({
      threadId: Schema.String,
      terminalId: Schema.optionalKey(TerminalId),
      cols: TerminalSize,
      rows: TerminalSize,
    }),
  }),
  /**
   * 关掉 zulv 的 agent 会话,新开一个终端并填好 agent 接回这个会话的命令(不带回车)。
   * `terminalId` 要是没用过的;有进行中或排队的回合时拒绝。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("continueInTerminal"),
    params: Schema.Struct({
      threadId: Schema.String,
      terminalId: TerminalId,
      cols: TerminalSize,
      rows: TerminalSize,
    }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("terminalInput"),
    params: Schema.Struct({
      threadId: Schema.String,
      terminalId: Schema.optionalKey(TerminalId),
      data: Schema.String,
    }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("terminalResize"),
    params: Schema.Struct({
      threadId: Schema.String,
      terminalId: Schema.optionalKey(TerminalId),
      cols: TerminalSize,
      rows: TerminalSize,
    }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("closeTerminal"),
    params: Schema.Struct({
      threadId: Schema.String,
      terminalId: Schema.optionalKey(TerminalId),
    }),
  }),
  /**
   * 服务端这台电脑上装了哪些编辑器 / 文件管理器 / 终端。只有网页和服务端在同一台电脑上(`localClient`)
   * 时才有;否则 `local` 为 false、列表为空。
   */
  Schema.Struct({ id: Id, method: Schema.Literal("listEditors") }),
  /** 用指定的应用打开线程的工作目录(worktree 还没建就先建)。只接受 `listEditors` 里的 id。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("openInEditor"),
    params: Schema.Struct({ threadId: Schema.String, editorId: Schema.String }),
  }),
  /** 线程 agent 启动、还活着的进程(见 AgentProcess);只读。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("listAgentProcesses"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /** 结束线程 agent 启动的一个进程(连同子孙进程,SIGTERM);只认 `listAgentProcesses` 眼下列得出的。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("stopAgentProcess"),
    params: Schema.Struct({ threadId: Schema.String, pid: Schema.Number }),
  }),
  /** 线程里服务端还记着的终端(含已退出、还没关掉的),客户端用它对齐自己的标签页。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("listTerminals"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("subscribeTerminal"),
    params: Schema.Struct({
      threadId: Schema.String,
      terminalId: Schema.optionalKey(TerminalId),
      afterOffset: Schema.optionalKey(Schema.Number),
    }),
  }),
  /**
   * 订阅线程里检测到的本机服务(见 ThreadPort):有订阅时服务端每隔几秒查一次线程的终端和 agent 进程(连同子孙进程)
   * 在监听哪些端口,变了就推一份完整列表;订阅后马上推第一份。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("subscribePorts"),
    params: Schema.Struct({ threadId: Schema.String }),
  }),
  /**
   * 声明这个连接能当内置浏览器的宿主(桌面版页面):之后 agent 调用 `browser_*` 工具时,服务端把命令推给最近活跃的、
   * 能力够的宿主(推送是 BrowserHostItem)。连接断开或取消订阅就不再是宿主。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("subscribeBrowserHost"),
    params: Schema.Struct({ capabilities: Schema.Array(BrowserHostCapability) }),
  }),
  /**
   * 网页版内置浏览器的预览:服务端为这个本机回环地址开(或复用)一个转发端口,给一张一次性票据。
   * 页面用 `http://<自己的主机名>:<port><path>?zulv_preview=<ticket>` 放进 iframe。只接受 localhost / 127.0.0.1 之类。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("openPreview"),
    params: Schema.Struct({ threadId: Schema.String, url: Schema.String }),
  }),
  /**
   * 对话里外链的摘要卡片:服务端不带凭据抓公网网页,取标题、描述和封面图(见服务端 browser/linkPreview.ts)。
   * 抓不到时结果是 null。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getLinkPreview"),
    params: Schema.Struct({ url: Schema.String }),
  }),
  /** 宿主回复一条浏览器命令:成功带 `result`(JSON),失败带 `error`(英文,原样给 agent 看)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("respondBrowserCommand"),
    params: Schema.Struct({
      requestId: Schema.String,
      result: Schema.optionalKey(Schema.Unknown),
      error: Schema.optionalKey(Schema.String),
    }),
  }),
  /** 开一个临时会话再关掉,确认 agent 真的能起来;会 spawn 进程,所以是 admin。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("probeAgent"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  Schema.Struct({ id: Id, method: Schema.Literal("listAgents") }),
  /** 某个 agent 的模型:上次读取到的完整清单,以及隐藏、手动添加、收藏的设置。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAgentModels"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /**
   * 手动读取 agent 报告的模型清单(开一个临时会话,会 spawn 进程)并存下来;不会改隐藏、收藏和手动添加的设置。
   * 只在用户在设置里点"读取"时才调,对话里的选择只用已存下的清单。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("fetchAgentModels"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /**
   * 改模型在选择器里的显示:`hidden` 是从读取到的清单里隐藏的 id(整份替换),`custom` 是手动添加的模型
   * (整份替换,总是显示),`order` 是手动排的顺序(整份替换)。不传的字段不动。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("updateAgentModels"),
    params: Schema.Struct({
      agentId: Schema.String,
      hidden: Schema.optionalKey(Schema.Array(Schema.String)),
      custom: Schema.optionalKey(Schema.Array(AgentModel)),
      order: Schema.optionalKey(Schema.Array(Schema.String)),
      /** 设置这个 Provider 的套餐;传 null 是清掉(不按套餐标记模型)。 */
      plan: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  }),
  /** 收藏/取消收藏一个模型:收藏的排在前面,选择器里有单独的"收藏"页。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setModelFavorite"),
    params: Schema.Struct({
      agentId: Schema.String,
      modelId: Schema.String,
      favorite: Schema.Boolean,
    }),
  }),
  /**
   * 重新检查 Provider 的状态(版本、能否启动、登录状态)并返回最新列表;会 spawn agent 进程,所以是 admin。
   * 不传 agentId 就检查所有开着且装了的。这是用户主动点"刷新",对 ACP agent 会多开一个临时会话来确认登录状态;
   * 后台定时检查不做这一步。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("checkAgents"),
    params: Schema.Struct({ agentId: Schema.optionalKey(Schema.String) }),
  }),
  /**
   * 各 Provider 当前版本和最新版本。`refresh` 为真时重新握手读当前版本(会 spawn 进程)并重查最新版本;
   * 否则用上次检查的结果和 30 分钟内查到的最新版本。会联网访问 npm 和 ACP Registry,所以是 admin。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAgentVersions"),
    params: Schema.Struct({ refresh: Schema.optionalKey(Schema.Boolean) }),
  }),
  /** 能查额度的 agent id(不 spawn 进程,立刻返回);界面据此逐个 `getAgentQuotas`,谁先查完谁先显示。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAgentQuotaTargets"),
    params: Schema.Struct({}),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAgentQuotas"),
    params: Schema.Struct({
      agentId: Schema.optionalKey(Schema.String),
      refresh: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  /** 领取今天的签到点数(CodeBuddy 国内版):会改账号状态,幂等,今天签过就不再请求领取。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("claimAgentCheckin"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /**
   * 把 Provider 装到 zulv 自己的目录里(固定的包和版本,不装到全局;需要服务端有 npm 和 Node)。会下载并运行 npm,所以是 admin。
   * 装完才返回;失败抛错。没有 `setup.installable` 的 Provider 只能用户自己装。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("installAgent"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /** 取消正在进行的安装(没有就什么也不做)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("cancelAgentInstall"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /** 删掉 zulv 装的那份(不碰用户自己装的);安装还在进行时拒绝。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("removeAgentInstall"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /** 把 zulv 管理的 Provider 手动升级到最新版本(npm 的 latest 或 ACP Registry 最新版);已是最新时直接返回。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("upgradeAgent"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /**
   * 升级一键升级核对过的 Provider 的某个包(`AgentVersionEntry.packages`):zulv 装的走 `upgradeAgent`,
   * 用户自己装的按原来的安装方式升级(`claude update`、`codex update`、`npm install -g --prefix …`、`brew upgrade`)。
   * 会改服务端那台电脑上的程序,所以是 admin;装完才返回,升级后版本没变也算失败。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("upgradeAgentPackage"),
    params: Schema.Struct({ agentId: Schema.String, packageId: AgentPackageRole }),
  }),
  /** 开启/关闭 Provider:关掉的不出现在选择器里,新对话和切换都会被拒绝,用它的对话发不出消息。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setAgentEnabled"),
    params: Schema.Struct({ agentId: Schema.String, enabled: Schema.Boolean }),
  }),
  /** 手动排序 Provider(设置里拖拽):`agentIds` 排在最前,其余保持原顺序。顺序也是选择器里的排列。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("reorderAgents"),
    params: Schema.Struct({ agentIds: Schema.Array(Schema.String) }),
  }),
  /**
   * 添加一个 Provider 实例:
   * `builtin` 用内置预设 `base`(`agentId` 等于 `base` 就是启用默认槽,否则是同一预设的额外实例);
   * `command` 是本地命令(命令按空白切分,不经过 shell)。`agentId` 不传就按名字生成。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("addAgent"),
    params: Schema.Struct({
      source: AgentSource,
      base: Schema.optionalKey(Schema.String),
      agentId: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
      kind: Schema.optionalKey(AgentKind),
      command: Schema.optionalKey(Schema.String),
      env: Schema.optionalKey(AgentEnv),
      profile: Schema.optionalKey(AgentProfile),
      /** 实例标识色(`#rrggbb`);未传时同供应商添加多份实例由服务端自动分配不同颜色。 */
      color: Schema.optionalKey(Schema.String),
    }),
  }),
  /**
   * 从账号 JSON 建预设 `base` 的实例,一个账号一个,各用托管的账号目录;只对
   * `isolation.canImportAccounts` 的开放。JSON 里是登录凭据,写进账号目录,zulv 不另存。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("importAgentAccounts"),
    params: Schema.Struct({
      base: Schema.String,
      json: Schema.String,
      shareConfig: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  /** 某个 Provider 的登录状态和可用的登录方式(会按需 spawn 它来读 authMethods)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAgentAuth"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /** 开始用某个登录方式登录;立刻返回,进度靠 `getAgentAuth` 轮询。终端方式会在服务端开 pty,所以是 admin。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("startAgentAuth"),
    params: Schema.Struct({ agentId: Schema.String, methodId: Schema.String }),
  }),
  /** 回应登录中的交互:确认/拒绝打开链接,或给终端输入、调整大小。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("respondAgentAuth"),
    params: Schema.Struct({
      agentId: Schema.String,
      flowId: Schema.String,
      interactionId: Schema.String,
      response: AgentAuthResponse,
    }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("cancelAgentAuth"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /** 登出(只有 agent 声明支持 logout 的)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("logoutAgent"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /** 在 ACP 官方 Registry 里搜索(索引里的每一条;zulv 装不了的 `supported` 为 false);会联网。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("searchAcpRegistry"),
    params: Schema.Struct({
      query: Schema.String,
      limit: Schema.optionalKey(Schema.Number),
    }),
  }),
  /**
   * 把 Registry 里的 agent 装到 zulv 自己的目录(固定到 Registry 当前的精确版本,会下载并运行 npm,所以是 admin)。
   * 装完才返回;之后用 `addAgent`(`source: "registry"`)把它加成实例。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("prepareAcpRegistryAgent"),
    params: Schema.Struct({
      registryId: Schema.String,
      source: Schema.optionalKey(AcpRegistrySource),
    }),
  }),
  /** `prepareAcpRegistryAgent` 进行中的进度(它要等装完才返回,界面轮询这个);没在装是 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAcpRegistryInstallProgress"),
    params: Schema.Struct({ registryId: Schema.String }),
  }),
  /** 新建(不传 agentId)或修改自定义 agent;命令按空白切分,不经过 shell。内置预设实例只能改名字。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("saveAgent"),
    params: Schema.Struct({
      agentId: Schema.optionalKey(Schema.String),
      name: Schema.String,
      kind: AgentKind,
      command: Schema.String,
    }),
  }),
  /** 读某个 Provider 实例的环境变量(含值,所以是 admin)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getAgentEnv"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  /** 整份替换某个 Provider 实例的环境变量(内置默认槽也可以)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setAgentEnv"),
    params: Schema.Struct({ agentId: Schema.String, env: AgentEnv }),
  }),
  /** 更新某个 Provider 实例的账号目录隔离配置(内置默认槽只能设为 default 或 custom)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setAgentProfile"),
    params: Schema.Struct({ agentId: Schema.String, profile: AgentProfile }),
  }),
  /** 设置或清除某个 Provider 实例的标识颜色(`#rrggbb`,传 null 清除回自动/无色)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setAgentColor"),
    params: Schema.Struct({ agentId: Schema.String, color: Schema.NullOr(Schema.String) }),
  }),
  /** 设置或清除某个 Provider 的图标(格式见 `AgentInfo.icon`,传 null 清除、回到自动识别)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("setAgentIcon"),
    params: Schema.Struct({ agentId: Schema.String, icon: Schema.NullOr(Schema.String) }),
  }),
  /** 删除 Provider 实例;内置默认槽是"重置"(回到出厂的显示和开关,清掉环境变量)。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("removeAgent"),
    params: Schema.Struct({ agentId: Schema.String }),
  }),
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getTurnDiff"),
    params: Schema.Struct({
      threadId: Schema.String,
      runId: Schema.String,
      /** 只要这一个文件的改动(路径相对仓库根);整份 diff 被截断后逐个文件补读用。 */
      path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
    }),
  }),
  /** 一份 diff(某一轮、或整分支)涉及的文件和各自的增删行数;diff 被截断后用它知道还缺哪些文件。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getDiffFileList"),
    params: Schema.Struct({
      threadId: Schema.String,
      /** 不给就是整分支(worktree 线程)。 */
      runId: Schema.optionalKey(Schema.String),
    }),
  }),
  /**
   * 输入框 `/` 列表里 agent 的命令:线程开着的会话用的就是这个 agent 时给它报的;否则给 5 分钟内读过的;
   * 再不然开临时会话在项目目录里读一次再返回(会 spawn 进程)。读不出来退回上次的,都没有是空列表。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("listSlashCommands"),
    params: Schema.Struct({
      agentId: Schema.String,
      projectId: Schema.String,
      threadId: Schema.optionalKey(Schema.String),
    }),
  }),
  /**
   * 输入框 `@` 引用的文件和文件夹:在线程的工作目录(还没建好就是项目目录)里按名字搜,路径相对那个目录。
   * Git 仓库只列跟踪的和没被忽略的;"无项目"的新对话没有可搜的,返回空列表。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("searchWorkspaceFiles"),
    params: Schema.Struct({
      projectId: Schema.String,
      threadId: Schema.optionalKey(Schema.String),
      query: Schema.String.check(Schema.isMaxLength(256)),
    }),
  }),
  /**
   * 右侧面板看工作目录里的一个文件:`path` 相对线程的工作目录(还没建好的 worktree 退回项目目录);
   * 解开符号链接后不在里面的拒绝(invalid),不存在是 not_found。最多给 1 MiB,二进制不给内容。
   * 图片(按文件头认)整张给在 `image` 里;工作目录外只给这个对话里出现过绝对路径的图片。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("readWorkspaceFile"),
    params: Schema.Struct({
      threadId: Schema.String,
      path: Schema.String.check(Schema.isMaxLength(4096)),
    }),
  }),
  /**
   * 预览工作目录里的 `.html` / `.htm`:返回同源的预览地址(放进沙箱 iframe)。页面只能读它所在目录及以下的文件,
   * `network` 为 true 才许加载 https 资源;`external` 表示 HTML 里引用了外部地址。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("openHtmlPreview"),
    params: Schema.Struct({
      threadId: Schema.String,
      path: Schema.String.check(Schema.isMaxLength(4096)),
      network: Schema.Boolean,
    }),
  }),
  /**
   * 源代码管理里"文件"区:列工作目录里某个目录的直接子项(`path` 相对工作目录,"" 是根)。
   * 和 `searchWorkspaceFiles` 查同一份索引(不读磁盘目录),所以看不到被忽略的文件和空目录;
   * `refresh` 丢掉索引缓存重新建。目录在前,按名字自然排序。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("listWorkspaceDirectory"),
    params: Schema.Struct({
      projectId: Schema.String,
      threadId: Schema.optionalKey(Schema.String),
      path: Schema.String.check(Schema.isMaxLength(4096)),
      refresh: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  /**
   * 线程早期回合的条目(长对话分页,见 snapshot 的 `olderRuns`):按传入顺序取整个 run 的条目,
   * 累计到大小上限为止(至少一个 run);result 的 `runIds` 是实际取到的(不存在的 run 跳过)。
   */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getThreadItems"),
    params: Schema.Struct({
      threadId: Schema.String,
      runIds: Schema.Array(Schema.String).check(Schema.isMaxLength(500)),
    }),
  }),
  /** 对话内查找:在用户消息和回复的原文里数命中(不区分大小写),按时间线顺序。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("searchThread"),
    params: Schema.Struct({
      threadId: Schema.String,
      query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
    }),
  }),
  /** 一次工具调用的详情(命令、输出、diff);没有详情时 result 为 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getToolDetail"),
    params: Schema.Struct({ threadId: Schema.String, itemId: Schema.String }),
  }),
  /** 整分支 diff:worktree 从项目 HEAD 切出以来的全部改动。线程没有 worktree 时 result 为 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("getWorktreeDiff"),
    params: Schema.Struct({
      threadId: Schema.String,
      /** 只要这一个文件的改动(路径相对仓库根)。 */
      path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
    }),
  }),
  /** 回退到某一轮时,勾选"还原文件"能还原、要跳过哪些文件;不能还原时 preview 为 null。 */
  Schema.Struct({
    id: Id,
    method: Schema.Literal("previewRewind"),
    params: Schema.Struct({ threadId: Schema.String, fromRunId: Schema.String }),
  }),
]);
export type ClientFrame = typeof ClientFrame.Type;
export type RpcMethod = ClientFrame["method"];

export const RpcErrorCode = Schema.Literals([
  "rejected",
  "not_found",
  "invalid",
  "unauthorized",
  /** 已登录,但缺少这个方法需要的权限。 */
  "forbidden",
  "internal",
]);
export type RpcErrorCode = typeof RpcErrorCode.Type;

/** provider 真正支持的能力;界面按它降级,而不是按 provider 名字分支。 */
export const ProviderCapabilities = Schema.Struct({
  approvals: Schema.Boolean,
  /** 计划模式:native = agent 有原生的计划模式;none = 没有(开关置灰)。用过之后才知道,没有这个字段 = 还不知道。 */
  planMode: Schema.optionalKey(Schema.Literals(["native", "none"])),
  /** agent 是否声明了 smart-approve 原生模式(分类器审批,如 Mistral Vibe);界面据此决定提供不提供这一档。用过之后才知道。 */
  smartApprove: Schema.optionalKey(Schema.Boolean),
  /** 能在 agent 自己的终端界面里接着这个对话(`continueInTerminal`)。 */
  terminalResume: Schema.optionalKey(Schema.Boolean),
  /** zulv 能采到它的回合用量(token 或点数)。 */
  usageReporting: Schema.optionalKey(Schema.Boolean),
});
export type ProviderCapabilities = typeof ProviderCapabilities.Type;

/** dev 比 prod 多一些诊断信息和入口(连接、provider 健康检查等)。 */
export const ServerMode = Schema.Literals(["dev", "prod"]);
export type ServerMode = typeof ServerMode.Type;

/** 发行渠道:日常用的 prod 和开发用的 dev。网页据此换标题、图标并显示 DEV 角标。 */
export const ServerChannel = Schema.Literals(["dev", "prod"]);
export type ServerChannel = typeof ServerChannel.Type;

/**
 * Provider 的整体状态:ready 能用;warning 装着但有问题(例如没登录);error 没装或起不来;
 * disabled 在设置里关着。
 */
export const AgentStatus = Schema.Literals(["ready", "warning", "error", "disabled"]);
export type AgentStatus = typeof AgentStatus.Type;

/** 登录状态:unknown 是没法确定(例如后台只做了握手,没开会话)。 */
export const AgentAuthStatus = Schema.Literals(["authenticated", "unauthenticated", "unknown"]);
export type AgentAuthStatus = typeof AgentAuthStatus.Type;

/** 当前用的账号(agent 自己报告):例如 "Claude subscription"(OAuth token)、"Anthropic API key"(ANTHROPIC_API_KEY)。 */
export const AgentAccount = Schema.Struct({
  label: Schema.String,
  /** 补充说明:凭据来自哪里、登录邮箱等。 */
  detail: Schema.optionalKey(Schema.String),
});
export type AgentAccount = typeof AgentAccount.Type;

/** 怎么装:zulv 能不能替用户装、装没装、装的进度,以及用户自己装时的提示。 */
export const AgentSetup = Schema.Struct({
  /** 有固定的包可以由 zulv 装到自己的目录里。 */
  installable: Schema.Boolean,
  /** 现在就能点安装:installable、没在装、服务端有 npm 和 Node。 */
  canInstall: Schema.Boolean,
  /** zulv 装过一份(不代表正在用它:用户自己装的在 PATH 里就优先用那个)。 */
  managed: Schema.Boolean,
  /** 现在就能由 zulv 手动升级:正在用 zulv 装的那份、没在装、服务端条件满足、且有可查的最新版本来源。 */
  canUpgrade: Schema.optionalKey(Schema.Boolean),
  installing: Schema.Boolean,
  /** 正在装时的进度。 */
  installProgress: Schema.optionalKey(AgentInstallProgress),
  /** installable 但现在装不了的原因(英文兜底):没有 npm、Windows 等。 */
  installBlocked: Schema.optionalKey(Schema.String),
  /** 上次安装失败的原因(英文兜底);下次安装开始时清掉。 */
  installError: Schema.optionalKey(Schema.String),
  /** zulv 会装的包和版本。 */
  package: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  /** 用户自己装时的命令和文档,给界面显示/复制。 */
  installCommand: Schema.optionalKey(Schema.String),
  documentationUrl: Schema.optionalKey(Schema.String),
});
export type AgentSetup = typeof AgentSetup.Type;

export const AgentInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: AgentKind,
  command: Schema.Array(Schema.String),
  /** 内置预设的默认槽:不能改、不能删(只能重置)。 */
  builtin: Schema.Boolean,
  source: AgentSource,
  /** `builtin` 实例对应的预设 id;`registry` 实例对应的 registry agent id。 */
  base: Schema.optionalKey(Schema.String),
  /**
   * 出现在设置的 Provider 列表里:额外实例总是;内置默认槽只有默认开着的、开过或改过的
   * (没出现的在"添加 Provider"向导里选)。
   */
  listed: Schema.Boolean,
  /** 设了哪些环境变量(只给名字,值只有 admin 通过 getAgentEnv 能读)。 */
  envNames: Schema.Array(Schema.String),
  /** 账号目录隔离配置;未配置或旧服务端不带时等同 `{ mode: "default" }`。 */
  profile: Schema.optionalKey(AgentProfileView),
  /** 实例标识颜色(`#rrggbb`),用于在多账号场景下区分不同实例。 */
  color: Schema.optionalKey(Schema.String),
  /** 用户指定的图标:`brand:<品牌>`(内置品牌图标)或 `data:image/png;base64,…`(上传的图片);没有就按名字和命令自动认。 */
  icon: Schema.optionalKey(Schema.String),
  /** 这个 Provider 支持怎样的自动账号目录隔离。 */
  isolation: Schema.optionalKey(AgentIsolationInfo),
  /** 命令找得到(只在 PATH 里找可执行文件,每次现算,不 spawn):找不到就是没装。 */
  installed: Schema.Boolean,
  /** 实际启动的是哪一份:`local` 是服务端 PATH 里的程序,`managed` 是 zulv 下载安装的那份;没装(或 demo)没有。 */
  origin: Schema.optionalKey(Schema.Literals(["local", "managed"])),
  /** 在设置里开着;关掉的不出现在选择器里,也不能用来开新对话。 */
  enabled: Schema.Boolean,
  status: AgentStatus,
  auth: AgentAuthStatus,
  /** 已登录时 agent 报告的账号;agent 不报告就没有。 */
  account: Schema.optionalKey(AgentAccount),
  /** agent 自己报告的版本;不知道就是 null。 */
  version: Schema.NullOr(Schema.String),
  /** 状态的英文说明(没装、起不来、没登录等);一切正常时没有。 */
  message: Schema.optionalKey(Schema.String),
  /** 上次检查的时间;null 是还没检查过(此时 status 只反映命令在不在 PATH 里)。 */
  checkedAt: Schema.NullOr(Schema.String),
  /** 安装相关;自定义命令和 demo 没有。 */
  setup: Schema.optionalKey(AgentSetup),
  capabilities: ProviderCapabilities,
  /** 对话里可选的模型:读取到的清单去掉隐藏的,加上手动添加的;空 = 只能用 agent 自己的默认。 */
  models: Schema.Array(AgentModel),
  /** 收藏的模型 id(只含 `models` 里有的)。 */
  favoriteModels: Schema.Array(Schema.String),
  /** agent 自己的默认模型(上次读取清单时它报告的当前模型,即使在选择器里被隐藏了);没读过或不知道就没有。 */
  defaultModel: Schema.optionalKey(AgentModel),
});
export type AgentInfo = typeof AgentInfo.Type;

export const AgentList = Schema.Struct({
  agents: Schema.Array(AgentInfo),
  /** 新建线程没指定 agent 时用的那个(MCP、旧线程也用它)。 */
  defaultAgentId: Schema.String,
});
export type AgentList = typeof AgentList.Type;

export const AgentModelState = Schema.Struct({
  /** 上次手动读取到的完整清单;没读过就是 null。 */
  fetched: Schema.NullOr(
    Schema.Struct({
      models: Schema.Array(AgentModel),
      /** agent 自己的默认(当前)模型;不知道就是 null。 */
      currentId: Schema.NullOr(Schema.String),
      fetchedAt: Schema.String,
    }),
  ),
  /** 从读取到的清单里隐藏的模型 id。 */
  hidden: Schema.Array(Schema.String),
  /** 手动添加的模型(清单里没有的),总是显示。 */
  custom: Schema.Array(AgentModel),
  /** 收藏的模型 id。 */
  favorites: Schema.Array(Schema.String),
  /** 手动排的顺序(模型 id);不在里面的排在后面,保持清单里的顺序。 */
  order: Schema.Array(Schema.String),
  /** 用户给这个 Provider 设的套餐(`plans` 里的 id);没设就是不按套餐标记模型。 */
  plan: Schema.optionalKey(Schema.String),
  /** 这个 Provider 按套餐限制模型时,可选的套餐(从低到高);没有这个字段就是不按套餐限制。 */
  plans: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  ),
});
export type AgentModelState = typeof AgentModelState.Type;

export const ServerInfo = Schema.Struct({
  mode: ServerMode,
  /** 发行渠道(`ZULV_CHANNEL`,没设时跟随 `mode`);老服务端没有这个字段,按 prod 处理。 */
  channel: Schema.optionalKey(ServerChannel),
  /** 当前连接拥有的权限。界面据此隐藏做不了的操作(服务端仍会校验)。 */
  scopes: Schema.Array(Scope),
  /** 当前连接对应的会话 id;owner 没有。 */
  sessionId: Schema.optionalKey(Schema.String),
  /** 仅在用配对码登录成功时返回:客户端存下来,以后用它登录。 */
  sessionToken: Schema.optionalKey(Schema.String),
  /** 对外地址(`ZULV_PUBLIC_URL`),生成配对链接时用。 */
  publicUrl: Schema.optionalKey(Schema.String),
  /**
   * 网页和服务端在同一台电脑上(连接来自回环地址、页面也是本机地址):"在编辑器中打开"这类
   * 在服务端电脑上开应用的功能只在这时有意义。
   */
  localClient: Schema.optionalKey(Schema.Boolean),
});
export type ServerInfo = typeof ServerInfo.Type;

export const ProbeResult = Schema.Struct({
  ok: Schema.Boolean,
  ms: Schema.Number,
  error: Schema.NullOr(Schema.String),
});
export type ProbeResult = typeof ProbeResult.Type;

/** 服务端管理的 worktree(清理界面用);`inUse` 表示线程还在,不能从这里删。 */
export const ManagedWorktree = Schema.Struct({
  path: Schema.String,
  threadId: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  branch: Schema.String,
  inUse: Schema.Boolean,
  changedFiles: Schema.Number,
  commitsAhead: Schema.Number,
  /** 最近一次动过它的时间:分支最后一次提交和目录修改时间里较晚的那个(ISO)。 */
  lastActivityAt: Schema.String,
});
export type ManagedWorktree = typeof ManagedWorktree.Type;

export const WorktreeSetupStageId = Schema.Literals(["create", "copy", "setup"]);
export type WorktreeSetupStageId = typeof WorktreeSetupStageId.Type;

export const WorktreeSetupStage = Schema.Struct({
  /** create = 建 worktree(检出文件);copy = 复制项目设置里的文件;setup = 创建后命令。 */
  id: WorktreeSetupStageId,
  status: Schema.Literals(["pending", "running", "done", "failed", "skipped"]),
  startedAt: Schema.optionalKey(Schema.String),
  endedAt: Schema.optionalKey(Schema.String),
});
export type WorktreeSetupStage = typeof WorktreeSetupStage.Type;

/**
 * 一个 worktree 的创建进度(只在服务端内存里,重启就没了)。
 * `failed` 是 worktree 没建成;创建后命令失败时 worktree 已经能用,phase 仍是 `done`,只有 setup 阶段是 `failed`。
 */
export const WorktreeSetupSnapshot = Schema.Struct({
  phase: Schema.Literals(["running", "done", "failed"]),
  stages: Schema.Array(WorktreeSetupStage),
  startedAt: Schema.String,
  /** 运行中是正在跑的命令输出的末尾;失败时是失败原因。 */
  output: Schema.optionalKey(Schema.String),
});
export type WorktreeSetupSnapshot = typeof WorktreeSetupSnapshot.Type;

export const WorktreeStatus = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
  /** worktree 目录是否还在(可能被手动删过)。 */
  exists: Schema.Boolean,
  /** 有未提交改动(含未跟踪文件)的文件数。 */
  changedFiles: Schema.Number,
  /** 丢弃分支会丢掉的提交数:该分支上、其他分支和远端都没有的提交。 */
  commitsAhead: Schema.Number,
  /** 还有几个别的线程在用这个 worktree;大于 0 时删线程不会删它。 */
  sharedBy: Schema.optionalKey(Schema.Number),
});
export type WorktreeStatus = typeof WorktreeStatus.Type;

export const GitChangeKind = Schema.Literals([
  "modified",
  "added",
  "deleted",
  "renamed",
  "copied",
  "typechange",
  "untracked",
  "conflicted",
]);
export type GitChangeKind = typeof GitChangeKind.Type;

export const GitFileStatus = Schema.Struct({
  /** 相对线程工作目录的路径。 */
  path: Schema.String,
  /** 重命名、复制的原路径。 */
  origPath: Schema.optionalKey(Schema.String),
  /** 暂存区相对 HEAD 的变化;没有就是 null。 */
  staged: Schema.NullOr(GitChangeKind),
  /** 工作区相对暂存区的变化(含未跟踪、冲突);没有就是 null。 */
  unstaged: Schema.NullOr(GitChangeKind),
});
export type GitFileStatus = typeof GitFileStatus.Type;

export const GitOperation = Schema.Literals(["merge", "rebase", "cherry-pick", "revert"]);
export type GitOperation = typeof GitOperation.Type;

export const GitStatus = Schema.Struct({
  /** 当前分支;HEAD 分离时为 null。 */
  branch: Schema.NullOr(Schema.String),
  detached: Schema.Boolean,
  /** HEAD 的短提交号;还没有任何提交时为 null。 */
  head: Schema.NullOr(Schema.String),
  upstream: Schema.NullOr(Schema.String),
  /** 推送、拉取用的远端名(upstream 所在的远端,没有就 origin 或唯一的那个);没有远端为 null。 */
  remote: Schema.NullOr(Schema.String),
  /** 比 upstream 多出的提交数;没有 upstream 时为 null。 */
  ahead: Schema.NullOr(Schema.Number),
  behind: Schema.NullOr(Schema.Number),
  /** worktree 线程:分支比 `base` 分支多出的提交数(没有 base 分支时比创建时的起点);其他线程为 null。 */
  baseAhead: Schema.NullOr(Schema.Number),
  /** worktree 线程:创建时选的基准分支(也是合并回去的目标);没有为 null。 */
  base: Schema.NullOr(Schema.String),
  /** `base` 分支上有、当前分支没有的提交数(基准分支往前走了多少);读不到 `base` 时为 null。 */
  baseBehind: Schema.NullOr(Schema.Number),
  files: Schema.Array(GitFileStatus),
  counts: Schema.Struct({
    staged: Schema.Number,
    unstaged: Schema.Number,
    untracked: Schema.Number,
    conflicted: Schema.Number,
  }),
  operation: Schema.NullOr(GitOperation),
  /** `files` 只给了前面一部分(`counts` 仍是全量)。 */
  truncated: Schema.Boolean,
});
export type GitStatus = typeof GitStatus.Type;

export const BranchList = Schema.Struct({
  /** 项目目录当前检出的分支;HEAD 分离为 null。 */
  current: Schema.NullOr(Schema.String),
  branches: Schema.Array(
    Schema.Struct({ name: Schema.String, kind: Schema.Literals(["local", "remote"]) }),
  ),
});
export type BranchList = typeof BranchList.Type;

export const CommitSummary = Schema.Struct({
  sha: Schema.String,
  shortSha: Schema.String,
  author: Schema.String,
  /** 作者时间,ISO 8601。 */
  date: Schema.String,
  subject: Schema.String,
  /** 指向这个提交的分支和标签。 */
  refs: Schema.Array(Schema.String),
});
export type CommitSummary = typeof CommitSummary.Type;

export const CommitDetail = Schema.Struct({
  message: Schema.String,
  patch: Schema.String,
  truncated: Schema.Boolean,
});
export type CommitDetail = typeof CommitDetail.Type;

export const BlameInfo = Schema.Struct({
  /** 提交的作者、时间、标题,按完整 sha 查;全 0 的 sha 是还没提交的行。 */
  commits: Schema.Record(
    Schema.String,
    Schema.Struct({ author: Schema.String, date: Schema.String, summary: Schema.String }),
  ),
  /** 文件每一行对应的提交 sha(第 1 行是下标 0)。 */
  lines: Schema.Array(Schema.String),
});
export type BlameInfo = typeof BlameInfo.Type;

export const PullRequestInfo = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  title: Schema.String,
  state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
  isDraft: Schema.Boolean,
  base: Schema.String,
  /** 检查项汇总;没有检查项为 null。 */
  checks: Schema.NullOr(
    Schema.Struct({ passing: Schema.Number, failing: Schema.Number, pending: Schema.Number }),
  ),
});
export type PullRequestInfo = typeof PullRequestInfo.Type;

export const PullRequestState = Schema.Struct({
  /** `gh` 的情况:没装 / 没登录 / 这个仓库的远端不是 GitHub / 可用。 */
  gh: Schema.Literals(["missing", "unauthenticated", "unsupported", "ready"]),
  /** 当前分支已有的 PR。 */
  pr: Schema.NullOr(PullRequestInfo),
  /** 远端的默认分支,开 PR 时的默认目标。 */
  defaultBase: Schema.NullOr(Schema.String),
});
export type PullRequestState = typeof PullRequestState.Type;

export const TurnDiff = Schema.Struct({ patch: Schema.String, truncated: Schema.Boolean });
export type TurnDiff = typeof TurnDiff.Type;

export const DirectoryEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  isGit: Schema.Boolean,
});
export type DirectoryEntry = typeof DirectoryEntry.Type;

export const DirectoryListing = Schema.Struct({
  /** 解析(realpath)后的绝对路径。 */
  path: Schema.String,
  /** 根目录没有上一级。 */
  parent: Schema.NullOr(Schema.String),
  home: Schema.String,
  separator: Schema.Literals(["/", "\\"]),
  /** 只含子目录,按名字排序。 */
  entries: Schema.Array(DirectoryEntry),
  /** 条目太多,只返回了前面一部分。 */
  truncated: Schema.Boolean,
});
export type DirectoryListing = typeof DirectoryListing.Type;

/** agent 公布的一条斜杠命令;用法是发一段以 `/name` 开头的文字。 */
export const SlashCommand = Schema.Struct({
  /** 不含前导 `/`,不含空白。 */
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** 收参数时有(`hint` 是参数提示);确定不收参数就没有。 */
  input: Schema.optionalKey(Schema.Struct({ hint: Schema.optionalKey(Schema.String) })),
  /** 命令从哪来(菜单按它分组);agent 不分就没有。 */
  source: Schema.optionalKey(Schema.Literals(["extension", "prompt", "skill"])),
  /** 来自用户级还是项目级的配置。 */
  scope: Schema.optionalKey(Schema.Literals(["user", "project"])),
});
export type SlashCommand = typeof SlashCommand.Type;

/** 工作目录里的一个文件或文件夹;`path` 相对工作目录,用 `/` 分隔。 */
export const WorkspaceEntry = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(["file", "directory"]),
});
export type WorkspaceEntry = typeof WorkspaceEntry.Type;

/** 工作目录里一个文件的内容(给右侧面板看)。 */
export interface WorkspaceFile {
  /** 相对工作目录,用 `/` 分隔(解开了符号链接)。 */
  readonly path: string;
  readonly content: string;
  /** 文件的总字节数。 */
  readonly size: number;
  /** 太大,`content` 只是开头。 */
  readonly truncated: boolean;
  /** 二进制文件:`content` 是空串。 */
  readonly binary: boolean;
  /** 图片(PNG/JPEG/GIF/WebP)的整张内容,`data` 是 base64;超过上限时没有它,`truncated` 为 true。 */
  readonly image?: { readonly mimeType: string; readonly data: string };
  /** 视频(MP4/WebM):`url` 是同源的临时播放地址,支持 Range。 */
  readonly video?: { readonly mimeType: string; readonly url: string };
}

/** 对话内查找的命中:每条有命中的条目一项,按时间线顺序;总数到上限为止(`truncated`)。 */
export interface ThreadSearchResult {
  readonly hits: ReadonlyArray<{
    readonly itemId: string;
    readonly runId: string;
    /** 条目的 ordinal(和挂着的条目排在一起用)。 */
    readonly ordinal: number;
    readonly count: number;
  }>;
  readonly truncated: boolean;
}

/** 各方法 result 的形状(线上的 result 字段是 unknown,调用方按方法收窄)。 */
export const AgentUpgradeResult = Schema.Struct({
  agents: AgentList,
  /** 是否真的装了更新的版本;已是最新时为 false。 */
  upgraded: Schema.Boolean,
  /** 升级后(或原本已是最新)的版本号。 */
  version: Schema.String,
});
export type AgentUpgradeResult = typeof AgentUpgradeResult.Type;
export const AgentPackageUpgradeResult = Schema.Struct({
  agents: AgentList,
  versions: AgentVersionList,
  /** 是否真的装了更新的版本;已是最新时为 false。 */
  upgraded: Schema.Boolean,
  /** 升级后(或原本已是最新)的版本号;读不出来是 null。 */
  version: Schema.NullOr(Schema.String),
});
export type AgentPackageUpgradeResult = typeof AgentPackageUpgradeResult.Type;
/** 网页的摘要;各字段页面没给就没有。 */
export interface LinkPreview {
  readonly title?: string;
  readonly description?: string;
  readonly siteName?: string;
  /** 封面图,公网 https 地址。 */
  readonly image?: string;
}

export interface RpcResults {
  readonly hello: ServerInfo;
  readonly listProjects: ReadonlyArray<Project>;
  readonly addProject: Project;
  readonly updateProject: Project;
  readonly removeProject: Record<string, never>;
  readonly openScratchProject: Project;
  readonly getServerSettings: ServerSettings;
  readonly updateServerSettings: ServerSettings;
  readonly listPrompts: ReadonlyArray<PromptItem>;
  readonly createPrompt: PromptItem;
  readonly updatePrompt: PromptItem;
  readonly deletePrompt: Record<string, never>;
  readonly recordPromptUse: PromptItem | null;
  readonly renamePromptGroup: { readonly updated: number };
  readonly clearPromptGroup: { readonly updated: number };
  readonly listPlugins: PluginList;
  readonly previewPlugin: PluginPreview;
  readonly previewPluginUpdate: PluginPreview;
  readonly installPlugin: PluginInfo;
  readonly discardPluginPreview: Record<string, never>;
  readonly removePlugin: Record<string, never>;
  readonly setPluginEnabled: PluginInfo;
  readonly setPluginProject: PluginInfo;
  readonly setPluginFailClosed: PluginInfo;
  readonly setPluginAutoApprove: PluginInfo;
  readonly listPluginHookRuns: { readonly runs: ReadonlyArray<PluginHookRun> };
  readonly getPluginServerConfig: PluginServerConfig;
  readonly setPluginServerConfig: PluginInfo;
  readonly saveManualMcpServer: PluginInfo;
  readonly listDirectory: DirectoryListing;
  readonly getProjectIcon: { readonly dataUrl: string | null };
  readonly dispatchCommand: { readonly sequence: number };
  readonly uploadAttachment: Attachment | null;
  readonly getAttachment: { readonly dataUrl: string | null };
  readonly cloneAttachment: Attachment | null;
  readonly subscribeShell: Record<string, never>;
  readonly subscribeThread: Record<string, never>;
  readonly unsubscribe: Record<string, never>;
  readonly getTurnDiff: TurnDiff;
  /** 没有 worktree(整分支)或没有检查点(某一轮)时为 null。 */
  readonly getDiffFileList: ReadonlyArray<CheckpointFile> | null;
  readonly getToolDetail: ToolDetail | null;
  readonly getThreadItems: {
    readonly items: ReadonlyArray<TurnItem>;
    readonly runIds: ReadonlyArray<string>;
  };
  readonly searchThread: ThreadSearchResult;
  readonly listSlashCommands: ReadonlyArray<SlashCommand>;
  readonly readWorkspaceFile: WorkspaceFile;
  readonly openHtmlPreview: { readonly url: string; readonly external: boolean };
  readonly searchWorkspaceFiles: {
    readonly entries: ReadonlyArray<WorkspaceEntry>;
    /** 结果或目录太多,没列全(再多打几个字缩小范围)。 */
    readonly truncated: boolean;
  };
  readonly listWorkspaceDirectory: {
    readonly entries: ReadonlyArray<WorkspaceEntry>;
    /** 这个目录太大或索引没收全,没列全。 */
    readonly truncated: boolean;
  };
  /** 线程没有 worktree 时为 null。 */
  readonly getWorktreeDiff: TurnDiff | null;
  readonly previewRewind: { readonly preview: RestorePreview | null };
  /** 线程没有 worktree 时为 null。 */
  readonly getWorktreeStatus: WorktreeStatus | null;
  /** 不是 Git 项目、工作目录还没建好、或读不出来时为 null。 */
  readonly getGitStatus: GitStatus | null;
  readonly getGitFileDiff: TurnDiff;
  readonly gitSetStaged: Record<string, never>;
  readonly gitDiscard: Record<string, never>;
  readonly gitApplyHunk: Record<string, never>;
  readonly gitResolveConflict: Record<string, never>;
  readonly gitOperation: { readonly done: boolean };
  readonly gitSwitchBranch: { readonly branch: string };
  readonly switchProjectBranch: { readonly branch: string };
  readonly gitDeleteBranch: {
    readonly deleted: boolean;
    /** 有没合并的提交,没删。 */
    readonly notMerged: boolean;
    /** 分支原来指向的提交,删错了可以找回。 */
    readonly was: string | null;
  };
  readonly getGitLog: {
    readonly commits: ReadonlyArray<CommitSummary>;
    readonly hasMore: boolean;
  };
  readonly getGitCommit: CommitDetail;
  readonly getGitBlame: BlameInfo;
  readonly gitCommit: { readonly sha: string; readonly subject: string };
  readonly generateCommitMessage: { readonly message: string };
  readonly gitSync: Record<string, never>;
  readonly rerunWorktreeSetup: {
    /** 配了创建后命令并且跑了。 */
    readonly ran: boolean;
    readonly ok: boolean;
    /** 命令失败时输出的末尾。 */
    readonly tail: string;
  };
  readonly listBranches: BranchList;
  readonly getAttemptSummary: AttemptSummary;
  readonly getAttemptsDiff: TurnDiff;
  readonly updateWorktreeFromBase: { readonly conflicts: boolean; readonly upToDate: boolean };
  readonly mergeWorktree: { readonly sha: string; readonly cleaned: boolean };
  readonly getPullRequest: PullRequestState;
  readonly createPullRequest: { readonly url: string };
  readonly generatePullRequestText: { readonly title: string; readonly body: string };
  readonly listWorktrees: ReadonlyArray<ManagedWorktree>;
  readonly getWorktreeSetup: WorktreeSetupSnapshot | null;
  readonly getUsageSummary: UsageSummaryResult;
  readonly getUsagePatterns: UsagePatternsResult;
  readonly getPromptWords: PromptWordsResult;
  readonly getCreditRates: CreditRateList;
  readonly setCreditRate: CreditRateList;
  readonly getThreadStats: ThreadStats;
  readonly inspectThreadContext: ContextBreakdown | null;
  readonly getWorktreeUsage: ReadonlyArray<{
    readonly path: string;
    readonly bytes: number | null;
  }>;
  readonly getStorageReport: StorageReport;
  readonly cleanupStorage: { readonly freedBytes: number };
  readonly getOldToolDetails: OldToolDetails;
  readonly clearToolDetails: OldToolDetails;
  readonly exportBackup: BackupResult;
  readonly stageRestore: RestoreSummary;
  readonly cancelRestore: Record<string, never>;
  readonly cleanupWorktrees: {
    readonly removed: ReadonlyArray<{
      readonly path: string;
      readonly branch: string;
      readonly projectName: string;
    }>;
    /** 因为有改动、有未合并提交或删不掉而留下的个数。 */
    readonly kept: number;
  };
  readonly removeWorktree: Record<string, never>;
  readonly openTerminal: TerminalInfo;
  readonly continueInTerminal: TerminalInfo;
  readonly terminalInput: Record<string, never>;
  readonly terminalResize: Record<string, never>;
  readonly closeTerminal: Record<string, never>;
  readonly listTerminals: ReadonlyArray<TerminalInfo>;
  /** 查不到进程树(Windows、ps 出错)时为 null;线程没有活着的 agent 会话时是空列表。 */
  readonly listAgentProcesses: ReadonlyArray<AgentProcess> | null;
  readonly stopAgentProcess: Record<string, never>;
  readonly listEditors: {
    readonly local: boolean;
    readonly editors: ReadonlyArray<EditorInfo>;
  };
  readonly openInEditor: Record<string, never>;
  readonly subscribeTerminal: Record<string, never>;
  readonly subscribePorts: Record<string, never>;
  readonly subscribeBrowserHost: Record<string, never>;
  readonly respondBrowserCommand: Record<string, never>;
  readonly openPreview: {
    readonly port: number;
    readonly ticket: string;
    /** 目标地址里的路径、查询和锚点。 */
    readonly path: string;
    /** 目标的来源(`http://localhost:5173`),地址栏显示用。 */
    readonly target: string;
  };
  readonly getLinkPreview: LinkPreview | null;
  readonly createPairing: PairingInfo;
  readonly listAuthSessions: ReadonlyArray<AuthSessionInfo>;
  readonly revokeAuthSession: Record<string, never>;
  readonly probeAgent: ProbeResult;
  readonly listAgents: AgentList;
  readonly checkAgents: AgentList;
  readonly getAgentQuotaTargets: AgentQuotaTargetList;
  readonly getAgentQuotas: AgentQuotaList;
  readonly claimAgentCheckin: AgentCheckinResult;
  readonly getAgentVersions: AgentVersionList;
  readonly installAgent: AgentList;
  readonly cancelAgentInstall: AgentList;
  readonly removeAgentInstall: AgentList;
  readonly upgradeAgent: AgentUpgradeResult;
  readonly upgradeAgentPackage: AgentPackageUpgradeResult;
  readonly getAgentModels: AgentModelState;
  readonly fetchAgentModels: AgentModelState;
  readonly updateAgentModels: AgentModelState;
  readonly setModelFavorite: AgentModelState;
  readonly setAgentEnabled: AgentInfo;
  readonly reorderAgents: AgentList;
  readonly getAgentAuth: AgentAuthState;
  readonly startAgentAuth: AgentAuthState;
  readonly respondAgentAuth: AgentAuthState;
  readonly cancelAgentAuth: AgentAuthState;
  readonly logoutAgent: AgentAuthState;
  readonly searchAcpRegistry: AcpRegistrySearchResult;
  readonly prepareAcpRegistryAgent: AcpRegistryPrepareResult;
  readonly getAcpRegistryInstallProgress: AgentInstallProgress | null;
  readonly addAgent: AgentInfo;
  readonly importAgentAccounts: AgentAccountImport;
  readonly saveAgent: AgentInfo;
  readonly getAgentEnv: AgentEnv;
  readonly setAgentEnv: AgentInfo;
  readonly setAgentProfile: AgentInfo;
  readonly setAgentColor: AgentInfo;
  readonly setAgentIcon: AgentInfo;
  readonly removeAgent: Record<string, never>;
}

export const ServerFrame = Schema.Union([
  Schema.Struct({ id: Id, result: Schema.Unknown }),
  Schema.Struct({
    id: Schema.NullOr(Id),
    error: Schema.Struct({
      code: RpcErrorCode,
      message: Schema.String,
      /** 需要按界面语言翻译时的 key;`message` 仍是英文兜底。 */
      key: Schema.optionalKey(ServerMessageKey),
      params: Schema.optionalKey(MessageParams),
    }),
  }),
  Schema.Struct({
    sub: Schema.Number,
    item: Schema.Union([
      ThreadStreamItem,
      ShellStreamItem,
      TerminalStreamItem,
      PortStreamItem,
      BrowserHostItem,
    ]),
  }),
]);
export type ServerFrame = typeof ServerFrame.Type;

export const ClientFrameFromJson = Schema.fromJsonString(ClientFrame);
export const ServerFrameFromJson = Schema.fromJsonString(ServerFrame);
