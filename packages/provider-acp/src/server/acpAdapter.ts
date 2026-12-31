import { randomUUID } from "node:crypto";
import {
  AcpConnection,
  AcpRequestError,
  type AcpConnectionStreams,
  type AcpSpawnOptions,
} from "@zulv/provider-acp/server/connection";
import {
  QUESTION_OPTIONS,
  URL_OPTIONS,
  type AdapterEvent,
  type AnswerInfo,
  type CompactionSupport,
  type ModelCatalog,
  type ModelInfo,
  type PlanModeSupport,
  type ContextBreakdownInfo,
  type ProviderAdapter,
  type ProviderInspection,
  type ProviderSession,
  type RuntimeMode,
  type SessionExtras,
  type SessionModelState,
  type SlashCommandInfo,
  type ThinkingLevelInfo,
} from "@zulv/provider-core/server/adapter";
import { parseFormElicitation, type ElicitationFormParams } from "./acpElicitation.ts";
import {
  AUTONOMOUS_IDLE_GRACE_MS,
  QUIET_TURN_END_MS,
  agentBusyOf,
  autonomousOnAutoEnd,
  autonomousOnBusy,
  autonomousOnPromptEnd,
  autonomousOnPromptStart,
  freshAutonomous,
  type AutonomousState,
} from "./acpAutonomous.ts";
import {
  goalOnAutonomousTurn,
  goalOnCompleted,
  goalOnPrompt,
  goalStopAction,
  type Goal,
  type GoalStop,
} from "./acpGoal.ts";
import { acpSlashCommands, type AcpAvailableCommand } from "./acpCommands.ts";
import { createDroidUsageTracker, type DroidUsageTracker } from "./acpDroidUsage.ts";
import {
  autoPermissionOption,
  isFactoryModeSet,
  isQoderModeSet,
  nativeModeId,
  permissionPaths,
  runtimeModeOfNative,
  type PermissionOption,
} from "./acpPermission.ts";
import {
  feedbackArtifactOf,
  firstNonPlan,
  modeAxesOf,
  parsePlanEntries,
  proposedPlanOf,
  stepsPlanOf,
  withAxisCurrent,
  withCurrentMode,
  type ModeAxes,
  type ModeAxis,
  type ModeSetup,
} from "./acpPlanMode.ts";
import { subagentInfo, subagentLaunch } from "./acpSubagent.ts";
import {
  acpToolDetail,
  acpToolImages,
  acpToolTitle,
  mergeToolStream,
  readBeforeEdit,
  readImageFile,
  singleLocation,
  toolImageFilePaths,
  type ToolStream,
} from "./acpToolDetail.ts";
import { ultracodeCommand, ultracodeSupported } from "./acpUltracode.ts";
import { parseContextMarkdown, parseContextReport } from "./acpContext.ts";
import {
  parseExtProgress,
  parseFxRecovery,
  parseOpencodeRetry,
  parseVibeRetrying,
  type ExtProgress,
  type FxRecovery,
  type OpencodeRetry,
  type VibeRetrying,
} from "./acpExtNotifications.ts";
import { compactCommandText, parseCompactReply } from "./acpCompact.ts";
import { parseCodexError, type CodexError } from "./acpCodexError.ts";
import {
  KIRO_AUTOPILOT_CONFIG_ID,
  kiroAutopilotValue,
  parseKiroContextBreakdown,
  parseKiroContextPercent,
  parseKiroTurnCredits,
} from "./acpKiro.ts";
import { parseQoderSessionCredits } from "./acpQoder.ts";
import { acpMcpServers, acpMcpTransports, type AcpMcpCapabilities } from "./acpMcp.ts";

export interface AcpAdapterOptions {
  /** 返回要 spawn 的命令(或现成的流,测试回放用);cwd 是线程的工作目录。 */
  readonly connect: (cwd: string) => AcpSpawnOptions | AcpConnectionStreams;
  /**
   * `false`:这个 agent 收到 SSE 的 MCP 服务会让整个 `session/new` 失败(Codex、opencode 2、DeepSeek),
   * 不管它声明了什么都不传 SSE。不传就看 agent 声明的 `mcpCapabilities.sse`。
   */
  readonly mcpSse?: boolean;
  /** 要不要向 agent 声明接收"下一步建议"(开会话时读一次);不传就是不要。一次性会话不会声明。 */
  readonly promptSuggestions?: () => boolean;
  /**
   * 回合末 `usage` 的口径核对过的 agent 才打开:打开后把它发成 `turn.usage` 供用量统计。
   * 别的 agent 的 `usage` 是不是"这一回合"的数字还没核对,所以默认不发(核对过的:Codex、Claude、omp、opencode、grok、Antigravity、Vibe、fx)。
   * `total`:只认回合合计(`usage`,模型靠 zulv 记录的);`by-model`:优先用 `_meta.quota.model_usage`
   * 的按模型拆分(Claude:一个回合可能还有子 agent 的别的模型),没有再退回合计;
   * `separate-reasoning`:同 `total`,但思考 token 在 `outputTokens` 之外(opencode);
   * `grok`:读 `_meta.usage`(输入含缓存,见 `parseGrokUsage`);
   * `cached-input`:读回合合计 `usage`,但 `inputTokens` 含缓存读、要减掉(vibe-acp 和 fx,见 `parseCachedInputUsage`)。
   */
  readonly turnUsage?: "total" | "by-model" | "separate-reasoning" | "grok" | "cached-input";
  /**
   * Factory Droid 在协议上不报用量,从它自己的会话记录里读(见 `acpDroidUsage.ts`):给出 droid 放会话记录的
   * 目录,回合收尾时把新增部分发成按模型的 `turn.usage`。
   */
  readonly droidSessionsDir?: string;
  /**
   * 能报上下文构成的 agent 才打开(`ProviderSession.inspectContext`):空闲时发本地命令 `/context`(agent 自己算、
   * 不调模型),`claude-markdown` 解析 Claude Code 回的 Markdown(`parseContextMarkdown`),
   * `omp-text` 解析 omp 回的纯文字(`parseContextReport`)。
   */
  readonly contextInspect?: "claude-markdown" | "omp-text";
  /**
   * 原生分支(ACP 的 Session Cursors 草案)只给核对过的 agent 开(Claude、Codex):声明 `session.cursors` / `session.rewind`,
   * 回合开始时 agent 报的游标发成 `turn.anchor`,回退和分支到新对话在 agent 自己的会话上截断或复制(`openBranch`)。
   * `fork`:agent 只能整个会话复制(`session/fork`,没有游标和 rewind;核对过 opencode 2.5.1 实测和
   * vibe-acp 3.2.3 源码 + 实测),不声明游标,只有从最新一轮分支到新对话走原生复制,回退和从中间分支照旧文字交接。
   */
  readonly branching?: boolean | "fork";
  /**
   * agent 自己续的回合没有忙 / 闲信号(opencode 2.5.1 实测:父回合返回后,后台子 agent 或后台 shell 跑完时它自己
   * 再跑一轮,只推送更新、不发开始、结束,也不报用量;vibe-acp 3.2.3 源码核对 + 实测:loop / goal 续的回合同样
   * 只推送更新)。打开后,回合之外到的新输出开一个自发回合,安静 `QUIET_TURN_END_MS` 并且没有在跑的工具、
   * 没有等回答的请求就收尾(见 `startsQuietTurn`)。这种回合的 token 记不到。
   */
  readonly quietTurns?: boolean;
  /**
   * 停止回合时顺带停掉目标(`_session/goal`)。核对过 claude-agent-acp 0.120.1 和 codex-acp 2.18.0,见 `acpGoal.ts`。
   */
  readonly goalStop?: GoalStop;
  /**
   * 声明 `plan`(核对过 codex-acp):待办清单改发 `plan_update`(`type: "items"`),计划模式写的 Markdown 计划
   * 随写随发 `plan_update`(`type: "markdown"`,每次是完整的当前内容),清单清空发 `plan_removed`。
   */
  readonly planUpdates?: boolean;
  /**
   * 声明 `subagents`(ACP 的 subagents 草案,核对过 codex-acp):子 agent 是独立的子会话,`subagent_update` 报它的
   * 名字和状态,子会话自己的工具调用挂在它的卡片下面(见 `handleSubagent`)。
   */
  readonly subagents?: boolean;
  /**
   * vibe-acp 的压缩不走 `compaction_update`(3.2.3 源码核对 + 实测):手动 `/compact` 发两张工具卡——
   * 摘要卡(标题固定为 "Compacting conversation history...",完成时 content 里是摘要正文)和检查点卡
   * (`_meta.checkpoint_kind` 是 `"compaction"`,rawInput 带 `trigger`),自动压缩只有检查点卡。
   * 打开后 `handleVibeCompaction` 把卡片合成一条 `compaction.updated`,卡片本身不出(检查点卡在
   * wire 上可能一直不完成,不出才能避免转圈)。
   */
  readonly vibeCompaction?: boolean;
  /**
   * 声明 Zed 的终端卡片 `_meta` 约定(`clientCapabilities._meta.terminal_output`,核对过 deepseek-acp
   * 0.14.0):命令输出改走工具调用 `_meta` 里的 `terminal_output`(`{ terminal_id, data }`)与
   * `terminal_exit`,结果更新不带 content。不声明时这类 agent 把输出降级成围栏文本块。
   * 只给核对过的 agent 开——声明会改变 agent 的发包行为,别到处打开。
   */
  readonly terminalOutput?: boolean;
  /**
   * Kiro 的权限控制不在 mode 轴上、而是独立的 `autopilot` select 配置项(on/off，3.13.0 实测):
   * `on` = "Agent executes tools without confirmation"(≈ full-access),
   * `off` = "Agent asks for approval before file changes"(≈ approval-required)。
   * 打开后 `setRuntimeMode` 除了切 mode 轴,还会同步设置 `autopilot` 配置项;
   * auto-accept-edits / smart-approve 没有对应档,退到 `off`(最严格)。
   */
  readonly kiroAutopilot?: boolean;
  /**
   * Kiro 通过 `session_info_update` 的 `_meta.kiro.breakdown` 主动推送上下文构成
   * (3.13.0 实测:contextFiles / tools(builtin+mcp) / memory / kiroResponses / yourPrompts /
   * sessionFiles,每项带 tokens 和 percent)。打开后解析它并缓存,`inspectContext` 返回缓存的最新一份。
   */
  readonly kiroContext?: boolean;
  /**
   * Kiro 回合末在 `session_info_update` 的 `_meta.kiro`(`kind: "turn_completion"`)里报这个回合用了多少
   * credits(3.14.0 实测,见 `parseKiroTurnCredits`)。打开后发成 `turn.credits`。
   */
  readonly kiroCredits?: boolean;
  /**
   * Qoder 在每个 `session/prompt` 的响应(出错时在错误的 `data._meta`)里带会话累计的
   * `_meta.quota.total_credits`(1.2.4 实测,见 `parseQoderSessionCredits`)。打开后发成
   * `sessionTotal: true` 的 `turn.credits`,由上层按会话做差。
   */
  readonly qoderCredits?: boolean;
  /**
   * 原生权限模式切换会写穿 agent 自己的全局配置( fx 0.0.20 实测:`session/set_config_option` 改
   * mode 配置项会改写它全局 settings 里的 permission_mode,终端里直接用也跟着变)。打开后切成功
   * 记下待提示的模式,等调用方 `consumeGlobalModeSwitch` 取走写成时间线提示;切换本身照常做。
   */
  readonly modePersistsGlobally?: boolean;
  /**
   * agent 的生图工具结果只回落盘路径、不回传图片数据(grok 2.0.25 录制的线格式:GenerateImage 完成更新的
   * `rawOutput` 是 `{"type":"ImageGen","path":…}` 这样的对象,没有图片数据,它自己的 TUI 读文件展示,
   * ACP 客户端什么都看不到)。打开后适配器认这类结果(`toolImageFilePaths`),自己把文件读出来
   * (`readImageFile`)发成 `item.image`。读文件有安全闸:解析符号链接后必须在会话 cwd 或 `roots` 给的
   * 目录内、文件头必须是认得的图片、不超过 20MB,过不去静默跳过。
   */
  readonly imageFileResults?: {
    /** 除会话 cwd 之外允许读的目录(如 grok 的 `~/.grok`,生成的图落在它下面)。 */
    readonly roots?: ReadonlyArray<string>;
  };
}

type ToolStatus = "running" | "completed" | "failed";
type OwnedSetting = "model" | "thinking";

interface ToolState {
  title: string;
  kind: string;
  status: ToolStatus;
  /** 最近一次给出的 rawInput / content / rawOutput(ACP 的更新只替换给出的字段)。 */
  rawInput?: unknown;
  content?: unknown;
  rawOutput?: unknown;
  /** `_meta` 里分块发来的命令输出、退出码、MCP 进度(见 `mergeToolStream`)。 */
  stream?: ToolStream;
  /** `content` 里已经作为 `item.image` 发出去的图片张数。 */
  images?: number;
  /** 已经作为 `item.image` 发出去的落盘图片路径(见 `emitToolImageFiles`)。 */
  imageFilePaths?: string[];
  /** codex-acp 标的 MCP 工具调用(`_meta.is_mcp_tool_call`)。 */
  mcp?: true;
  /** 从 `_meta` 认出来的子 agent 信息(后来的更新不带 `_meta` 时沿用)。 */
  subagent?: true;
  parentId?: string;
  /** 原始工具名(opencode 在第一次 `tool_call` 里给的非标准字段 `name`)。 */
  name?: string;
  /** `locations` 里唯一的路径(见 `singleLocation`;后来的更新不带时沿用)。 */
  location?: string;
  /** 改文件之前的内容(kind `edit` 第一次有位置时读,见 `readBeforeEdit`);null 是读不到。 */
  before?: string | null;
}

/** 会话对象建好之前到的更新是哪个会话的(通知里的 `sessionId`;子 agent 会话的要丢掉)。 */
const earlySessionOf = new WeakMap<SessionUpdate, string>();

/** 建会话期间到的 `config_option_update`,已经被切模型的响应盖过(是切之前的状态):不再交给会话对象。 */
const supersededEarly = new WeakSet<SessionUpdate>();

/**
 * 会话对象建好之前到的通知(命令列表、用量、配置)。`withModel` 要等后到的 model 配置项,所以能等新的一条。
 */
class EarlyUpdates {
  readonly list: SessionUpdate[] = [];
  private readonly waiters = new Set<() => void>();

  push(update: SessionUpdate): void {
    this.list.push(update);
    for (const wake of this.waiters) wake();
  }

  /** 第一条满足条件的(已经到的也算);`ms` 之内没等到是 undefined。 */
  find(match: (update: SessionUpdate) => boolean, ms: number): Promise<SessionUpdate | undefined> {
    const found = this.list.find(match);
    if (found !== undefined || ms <= 0) return Promise.resolve(found);
    return new Promise((resolve) => {
      const done = (update: SessionUpdate | undefined) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(update);
      };
      const check = () => {
        const last = this.list.at(-1);
        if (last !== undefined && match(last)) done(last);
      };
      const timer = setTimeout(() => done(undefined), ms);
      this.waiters.add(check);
    });
  }
}

/**
 * 声明了配置项、但还没给 model 配置项时,等它后补的最长时间。kiro-cli 3.14 的模型列表是开会话后才从服务端拉的:
 * 没拉到时 `session/new` 只带模式等配置项,约几十毫秒后用 `config_option_update` 补上 model(实测);
 * 它的 ACP SDK 已经不认 `session/set_model`(报 -32603 PersistenceClassification),不能退回旧方法。
 */
const LATE_MODEL_OPTION_MS = 3000;

/** 子 agent 会话的卡片(见 `handleSubagent`);`runId` 是最近一次发卡片的回合。 */
interface SubagentCard {
  title: string;
  status: ToolStatus;
  description?: string;
  parentId?: string;
  runId: string | null;
}

interface SessionUpdate {
  readonly sessionUpdate?: string;
  readonly content?: {
    readonly type?: string;
    readonly text?: string;
    readonly data?: string;
    readonly mimeType?: string;
  };
  readonly toolCallId?: string;
  /** tool_call:原始工具名(opencode 的扩展字段) */
  readonly name?: unknown;
  /** tool_call / tool_call_update */
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly title?: string | null;
  /** notice(ACP 的 session notices,草案):`title` 一句话,`description` 可选的补充 */
  readonly description?: string | null;
  readonly kind?: string | null;
  readonly status?: string | null;
  /** usage_update */
  readonly used?: number;
  readonly size?: number;
  readonly cost?: { readonly amount?: number; readonly currency?: string } | null;
  /** available_commands_update */
  readonly availableCommands?: ReadonlyArray<AcpAvailableCommand> | null;
  /** prompt_suggestions_update */
  readonly suggestions?: ReadonlyArray<{
    readonly prompt?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
  }> | null;
  /** compaction_update / compaction_summary_chunk */
  readonly compactionId?: string;
  readonly summary?: ReadonlyArray<{ readonly type?: string; readonly text?: string }> | null;
  readonly error?: string | null;
  /** current_mode_update */
  readonly currentModeId?: string;
  /** config_option_update(完整的新配置) */
  readonly configOptions?: SessionSetup["configOptions"];
  /** plan(待办清单,整份替换) */
  readonly entries?: unknown;
  /** session_info_update:codex-acp 在 `_meta.codex.threadStatus` 里报线程忙不忙 */
  readonly _meta?: unknown;
  /** agent_message_chunk:同一条消息的块 id 相同(omp 带) */
  readonly messageId?: unknown;
  /** cursor_update(Session Cursors 草案):`cursorId` 不透明,不能解析;`capabilities` 说这个位置能不能 fork / rewind */
  readonly cursorId?: unknown;
  readonly capabilities?: unknown;
  /** subagent_update:子会话的 id 和它的状态(`{ state: "running" | "idle" | ..., stopReason? }`) */
  readonly sessionId?: unknown;
  readonly state?: unknown;
  /** plan_update:`{ type: "items", planId, entries }` 或 `{ type: "markdown", planId, content }`;plan_removed 只有 `planId` */
  readonly plan?: unknown;
  readonly planId?: unknown;
}

interface PendingRequest {
  respond(optionId: string, answers: ReadonlyArray<AnswerInfo> | undefined): void;
  /** 回合结束或被打断时,agent 还在等的请求用取消回掉。 */
  cancel(): void;
  /** 请求所在的回合(agent 撤回请求时据此收掉卡片)。 */
  readonly runId: string;
  /** 不挡回合的提问:回合结束、被打断都不撤回(会话关掉时随连接一起没了)。 */
  readonly background?: true;
  /** URL 模式表单的 `elicitationId`(agent 发 `elicitation/complete` 时据此收掉卡片)。 */
  readonly elicitation?: string;
}

/** ACP 的 URL 模式表单(`elicitation/create` 的 `mode: "url"`)。 */
interface UrlElicitationParams {
  readonly message?: unknown;
  readonly url?: unknown;
  readonly elicitationId?: unknown;
}

interface PermissionParams {
  readonly toolCall?: {
    readonly toolCallId?: string;
    readonly title?: string | null;
    readonly kind?: string | null;
    readonly locations?: unknown;
    readonly content?: unknown;
    readonly rawInput?: unknown;
  };
  readonly options?: ReadonlyArray<{ optionId: string; name: string; kind: string }>;
}

const toolStatus = (status: string | null | undefined): ToolStatus | undefined =>
  status === "completed"
    ? "completed"
    : status === "failed"
      ? "failed"
      : status === "pending" || status === "in_progress"
        ? "running"
        : undefined;

interface InitializeResult {
  readonly agentInfo?: { readonly name?: string; readonly version?: string } | null;
  readonly authMethods?: ReadonlyArray<{ readonly name?: string }> | null;
  readonly agentCapabilities?: {
    /** `status` 有值:agent 实现了 `auth/status`(ACP 的账号状态查询)。 */
    readonly auth?: { readonly status?: unknown } | null;
    readonly loadSession?: boolean;
    readonly promptCapabilities?: { readonly image?: boolean };
    readonly mcpCapabilities?: AcpMcpCapabilities;
    readonly sessionCapabilities?: {
      readonly resume?: unknown;
      readonly delete?: unknown;
      readonly close?: unknown;
      readonly fork?: unknown;
      /** `session/set_title`:改 agent 自己记的会话标题(codex-acp 有)。 */
      readonly title?: unknown;
      /** `session/options`:不建会话就能拿到配置项(模型、强度……;codex-acp 有)。 */
      readonly options?: unknown;
    };
    /** Qoder 和 Factory Droid:原生 prompt 排队,回合运行中并发发 `session/prompt` 插话。 */
    readonly _meta?: {
      readonly qoder?: { readonly promptQueueing?: unknown } | null;
      readonly factory?: { readonly promptWhileRunning?: unknown } | null;
    } | null;
  };
  /** 预标准的插话扩展(`_session/steering`)写在顶层 `_meta.steering.supported`。 */
  readonly _meta?: {
    readonly steering?: { readonly supported?: unknown } | null;
    /** grok 2.0(unified)不报 agentInfo,版本挪到这里(实测 2.0.25 报 `"2.0.25"`)。 */
    readonly agentVersion?: unknown;
  } | null;
}

/**
 * 握手报的版本:`agentInfo.version` 优先;grok 2.0(unified)不报 agentInfo,版本在 `_meta.agentVersion`
 * (2.0.25 实测 probe)。都没有或不是非空字符串就是 null。
 */
export function agentVersionOf(
  init: {
    readonly agentInfo?: { readonly version?: string } | null;
    readonly _meta?: { readonly agentVersion?: unknown } | null;
  } | null,
): string | null {
  const reported = init?.agentInfo?.version?.trim();
  if (reported) return reported;
  const meta = init?._meta?.agentVersion;
  return typeof meta === "string" && meta.trim() !== "" ? meta.trim() : null;
}

interface SelectChoice {
  readonly value: string;
  readonly name?: string;
  readonly description?: string | null;
  /** agent 扩展字段(Kiro 的模型选项在 `_meta.kiro` 里带 rateMultiplier/rateUnit)。 */
  readonly _meta?: Record<string, unknown>;
}

interface SelectGroup {
  readonly group?: string;
  readonly name?: string;
  readonly options?: ReadonlyArray<SelectChoice>;
}

interface ConfigOption {
  readonly id?: string;
  readonly name?: string;
  readonly category?: string | null;
  readonly type?: string;
  readonly currentValue?: unknown;
  readonly options?: ReadonlyArray<SelectChoice | SelectGroup>;
}

/** `session/new`、`session/load`、`session/resume` 的响应里和选模型、模式有关的部分。 */
interface SessionSetup {
  readonly configOptions?: ReadonlyArray<ConfigOption> | null;
  /** 旧协议的 session mode。 */
  readonly modes?: {
    readonly currentModeId?: string;
    readonly availableModes?: ReadonlyArray<{ readonly id?: string; readonly name?: string }>;
  } | null;
  readonly models?: {
    readonly currentModelId?: string;
    readonly availableModels?: ReadonlyArray<{
      readonly modelId: string;
      readonly name?: string;
      readonly description?: string | null;
      /**
       * 模型自己的能力(grok 的扩展,别的 agent 不带):`totalContextTokens` 是默认上下文大小,
       * `contextWindows` 是可选档位(2.0 起)、`contextWindow` 是当前选中的档(选默认值时不出现),
       * `modelOptions` 是每模型的开关(如 2.0 的 fast)。grok 没有 context 的 model_config 选项,
       * 窗口大小只在这里报、设置走 set_model 的 `_meta.contextWindow`(2.0.25 实测)。
       */
      readonly _meta?: {
        readonly totalContextTokens?: unknown;
        readonly contextWindows?: unknown;
        readonly contextWindow?: unknown;
        readonly modelOptions?: unknown;
      } | null;
    }>;
  } | null;
}

const MAX_MODELS = 512;
const LIST_MODELS_TIMEOUT_MS = 20_000;
/** 命令列表在 `session/new` 之后很快就到;等不到就当没有。 */
const COMMANDS_GRACE_MS = 500;
/** 压缩的命令(claude-agent-acp、codex-acp 都在 `available_commands_update` 里公布它)。 */
const COMPACT_COMMAND = "compact";

type CacheUsage = NonNullable<Extract<AdapterEvent, { type: "context.updated" }>["cache"]>;
type PromptOutcome = {
  readonly status: "completed" | "interrupted" | "failed";
  readonly error: string | null;
  readonly limit?: "output" | "requests";
};
const PROMPT_OUTCOME_RANK: Record<PromptOutcome["status"], number> = {
  completed: 0,
  interrupted: 1,
  failed: 2,
};
const promptOutcomeOf = (stopReason: string | undefined): PromptOutcome => {
  switch (stopReason) {
    case "cancelled":
      return { status: "interrupted", error: null };
    case "refusal":
      return { status: "failed", error: "The agent refused the request." };
    case "max_tokens":
      return { status: "completed", error: null, limit: "output" };
    case "max_turn_requests":
      return { status: "completed", error: null, limit: "requests" };
    default:
      return { status: "completed", error: null };
  }
};
const isRecordValue = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
type TurnTokens = Extract<AdapterEvent, { type: "turn.usage" }>["parts"][number]["tokens"];

/** 缺省或 null 是 0;写了但不是非负有限数是 null(整条作废)。 */
const optionalCount = (value: unknown): number | null =>
  value === undefined || value === null ? 0 : (count(value) ?? null);

const tokensTotal = (tokens: TurnTokens): number =>
  tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output;

/**
 * 回合末 `usage` 里的 token 消耗(ACP 的 End-Turn Token Usage,草案):缺 `inputTokens` 或 `outputTokens`、
 * 或有一项不是非负有限数就是 undefined(没上报 ≠ 0)。`inputTokens` 按 Anthropic 口径不含缓存部分(codex-acp 已经减过);
 * `thoughtTokens` 是 `outputTokens` 的子集。
 */
export function parseTurnUsage(
  usage: unknown,
  /** opencode:思考 token 不在 `outputTokens` 里(`totalTokens` 是它们相加),所以输出要把思考补上。 */
  reasoningSeparate = false,
): TurnTokens | undefined {
  if (typeof usage !== "object" || usage === null) return undefined;
  const record = usage as Record<string, unknown>;
  const input = count(record["inputTokens"]);
  const output = count(record["outputTokens"]);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = optionalCount(record["cachedReadTokens"]);
  const cacheWrite = optionalCount(record["cachedWriteTokens"] ?? record["cacheCreationTokens"]);
  const reasoning = optionalCount(record["thoughtTokens"]);
  if (cacheRead === null || cacheWrite === null || reasoning === null) return undefined;
  return {
    input,
    cacheRead,
    cacheWrite,
    output: reasoningSeparate ? output + reasoning : output,
    reasoning,
  };
}

/**
 * 回合末 `usage` 里 `inputTokens` 含缓存读的口径(`cachedReadTokens` 是它的子集),减掉缓存读得到 zulv
 * 统一的不含缓存输入;没有缓存写字段。
 * - vibe-acp 3.2.3(源码 `agent.py` 的 `_usage`,回合开始拍快照、结束做差 + 实测一回合响应
 *   {inputTokens: 13141、outputTokens: 20、cachedReadTokens: 2048、totalTokens: 13161},归一后总量不变)
 *   没有思考字段,`reasoning` 恒为 0。
 * - fx 0.0.21(实测 probe)同一口径,另报 `thoughtTokens`(输出的子集,比照 grok 取小)。
 */
export function parseCachedInputUsage(usage: unknown): TurnTokens | undefined {
  if (typeof usage !== "object" || usage === null) return undefined;
  const record = usage as Record<string, unknown>;
  const rawInput = count(record["inputTokens"]);
  const output = count(record["outputTokens"]);
  if (rawInput === undefined || output === undefined) return undefined;
  const cacheRead = optionalCount(record["cachedReadTokens"]);
  const reasoning = optionalCount(record["thoughtTokens"]);
  if (cacheRead === null || reasoning === null) return undefined;
  return {
    input: Math.max(0, rawInput - cacheRead),
    cacheRead,
    cacheWrite: 0,
    output,
    reasoning: Math.min(reasoning, output),
  };
}

/** 同 `parseCachedInputUsage` 的口径,给 `context.updated` 算缓存命中率用(输入要用减掉缓存后的)。 */
function cachedInputCacheUsage(usage: unknown): CacheUsage | undefined {
  const tokens = parseCachedInputUsage(usage);
  return tokens === undefined ? undefined : { input: tokens.input, read: tokens.cacheRead };
}

/** grok 的一组用量:`inputTokens` 含缓存(读和写),`reasoningTokens` 是 `outputTokens` 的子集;换成不含缓存的口径。 */
function grokTokens(record: Record<string, unknown>): TurnTokens | undefined {
  const input = count(record["inputTokens"]);
  const output = count(record["outputTokens"]);
  const cacheRead = optionalCount(record["cachedReadTokens"]);
  const cacheWrite = optionalCount(record["cacheCreationTokens"]);
  const reasoning = optionalCount(record["reasoningTokens"]);
  if (input === undefined || output === undefined) return undefined;
  if (cacheRead === null || cacheWrite === null || reasoning === null) return undefined;
  return {
    input: Math.max(0, input - cacheRead - cacheWrite),
    cacheRead,
    cacheWrite,
    output,
    reasoning: Math.min(reasoning, output),
  };
}

/**
 * grok 的 `modelUsage` 键带 `-build` 这类产品后缀(实测会话里模型是 `grok-4.7`、键是 `grok-4.7-build`),
 * 直接用查不到价、也和选择器里的模型对不上。只在剥掉 `-build` 后能对上会话自己报的模型清单时才改名,
 * 精确命中和对不上的都保留原文。
 */
function grokModelName(key: string, knownModels: ReadonlySet<string> | undefined): string {
  if (knownModels === undefined || knownModels.has(key)) return key;
  const suffix = "-build";
  if (key.endsWith(suffix)) {
    const stripped = key.slice(0, key.length - suffix.length);
    if (stripped !== "" && knownModels.has(stripped)) return stripped;
  }
  return key;
}

/**
 * grok 回合末 `_meta.usage`:这个回合所有模型请求之和(`_meta` 顶层的 `inputTokens` 等只是最后一次请求),
 * `modelUsage` 按模型拆分。只有一个模型时当整个回合的合计(模型取 `_meta.modelId`,和会话里选的同名);
 * 有多个(子 agent 用了别的模型)才按模型拆,键经 `grokModelName` 归一。
 * `knownModels` 是会话自己报的模型 id 清单(见 `knownModelIdsOf`),没有就不改名。
 */
export function parseGrokUsage(
  meta: unknown,
  knownModels?: ReadonlySet<string>,
):
  | {
      readonly byModel: boolean;
      readonly parts: Array<{ readonly model?: string; readonly tokens: TurnTokens }>;
    }
  | undefined {
  const usage = isRecordValue(meta) && isRecordValue(meta["usage"]) ? meta["usage"] : null;
  if (usage === null) return undefined;
  const models = isRecordValue(usage["modelUsage"]) ? Object.entries(usage["modelUsage"]) : [];
  if (models.length > 1) {
    const parts: Array<{ readonly model: string; readonly tokens: TurnTokens }> = [];
    for (const [model, entry] of models) {
      const tokens = isRecordValue(entry) ? grokTokens(entry) : undefined;
      if (tokens === undefined) return undefined;
      if (tokensTotal(tokens) > 0) parts.push({ model: grokModelName(model, knownModels), tokens });
    }
    return { byModel: true, parts };
  }
  const tokens = grokTokens(usage);
  if (tokens === undefined) return undefined;
  const model = isRecordValue(meta) ? meta["modelId"] : undefined;
  return {
    byModel: false,
    parts: [{ tokens, ...(typeof model === "string" && model !== "" ? { model } : {}) }],
  };
}

/**
 * 回合末 `_meta.quota.model_usage`:按模型拆分的用量(claude-agent-acp 来自 SDK 的 `result.modelUsage`,
 * 算上子 agent、压缩等内部调用,所以可能比回合的 `usage` 大;deepseek-acp 0.14.0 发 codex-acp 同款形状;
 * Qoder CLI 1.1.86 实测也是这个结构,但 `token_count` 字段用 snake_case:`input_tokens` / `output_tokens` /
 * `cache_read_input_tokens` / `cache_creation_input_tokens`,当前后端报的数值全是 0)。
 * 每项的 `token_count` 口径同 `usage`:`inputTokens` 不含缓存,`cachedInputTokens` 是缓存读,
 * 缓存写 Claude 叫 `cachedWriteTokens`、codex / deepseek-acp 叫 `cacheWriteInputTokens`,都认;
 * 思考是输出的子集只展示)。任何一项写坏了整份作废(undefined);全 0 的项丢掉。
 */
export function parseModelUsage(
  meta: unknown,
): Array<{ readonly model: string; readonly tokens: TurnTokens }> | undefined {
  const quota = isRecordValue(meta) && isRecordValue(meta["quota"]) ? meta["quota"] : null;
  const list = quota?.["model_usage"];
  if (!Array.isArray(list)) return undefined;
  const rows: Array<{ readonly model: string; readonly tokens: TurnTokens }> = [];
  for (const item of list as unknown[]) {
    if (!isRecordValue(item) || !isRecordValue(item["token_count"])) return undefined;
    const model = item["model"];
    if (typeof model !== "string" || model === "") return undefined;
    const usage = item["token_count"];
    const input = count(usage["inputTokens"] ?? usage["input_tokens"]);
    const output = count(usage["outputTokens"] ?? usage["output_tokens"]);
    const cacheRead = optionalCount(
      usage["cachedInputTokens"] ?? usage["cachedReadTokens"] ?? usage["cache_read_input_tokens"],
    );
    const cacheWrite = optionalCount(
      usage["cachedWriteTokens"] ??
        usage["cacheWriteInputTokens"] ??
        usage["cache_creation_input_tokens"],
    );
    const reasoning = optionalCount(
      usage["reasoningOutputTokens"] ?? usage["reasoning_output_tokens"],
    );
    if (input === undefined || output === undefined) return undefined;
    if (cacheRead === null || cacheWrite === null || reasoning === null) return undefined;
    const tokens = { input, cacheRead, cacheWrite, output, reasoning };
    if (tokensTotal(tokens) > 0) rows.push({ model, tokens });
  }
  return rows;
}

/** codex-acp 在 `_meta.quota.model_usage[0].model` 里带这个回合用的模型名。 */
function turnUsageModel(meta: unknown): string | undefined {
  const quota = isRecordValue(meta) && isRecordValue(meta["quota"]) ? meta["quota"] : null;
  const list = quota?.["model_usage"];
  const first = Array.isArray(list) ? (list[0] as unknown) : undefined;
  const model = isRecordValue(first) ? first["model"] : undefined;
  return typeof model === "string" && model !== "" ? model : undefined;
}

/** `inputTokens` 按 Anthropic 口径不含缓存部分(Claude Code 就是这样报的);缺 `inputTokens` 或 `cachedReadTokens` 返回 undefined。 */
export function parseCacheUsage(usage: unknown): CacheUsage | undefined {
  if (typeof usage !== "object" || usage === null) return undefined;
  const record = usage as Record<string, unknown>;
  const input = count(record["inputTokens"]);
  const read = count(record["cachedReadTokens"]);
  if (input === undefined || read === undefined) return undefined;
  // 缓存写:Claude Code 叫 cachedWriteTokens,grok 叫 cacheCreationTokens
  const write = count(record["cachedWriteTokens"] ?? record["cacheCreationTokens"]);
  return { input, read, ...(write === undefined ? {} : { write }) };
}
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const textOf = (blocks: ReadonlyArray<{ readonly type?: string; readonly text?: string }>) =>
  blocks
    .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("");

/** vibe 压缩卡 content 里的正文(工具卡的 content 是 `{ type: "content", content: TextContentBlock }` 的数组)。 */
const vibeCardText = (content: unknown): string | undefined => {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    const inner = isRecordValue(block) ? block["content"] : null;
    if (
      isRecordValue(inner) &&
      inner["type"] === "text" &&
      typeof inner["text"] === "string" &&
      inner["text"].trim() !== ""
    )
      return inner["text"];
  }
  return undefined;
};

/** vibe 压缩卡失败的原因:摘要卡把错误放在 rawOutput 里(字符串),检查点卡放在 details 的 error 里。 */
const vibeCardError = (update: SessionUpdate): string | undefined => {
  const raw = (update as { readonly rawOutput?: unknown }).rawOutput;
  if (typeof raw === "string" && raw.trim() !== "") return raw;
  if (isRecordValue(raw) && typeof raw["error"] === "string" && raw["error"].trim() !== "")
    return raw["error"];
  return undefined;
};
const INSPECT_TIMEOUT_MS = 15_000;
/** 停目标实测都在一秒内返回;要短于停止回合的看门狗。 */
const GOAL_STOP_TIMEOUT_MS = 5000;

/** JSON-RPC 错误里 `data._meta`(`AcpRequestError` 带着原样的 `data`);别的错误没有。 */
const errorMeta = (error: unknown): unknown =>
  error instanceof AcpRequestError && isRecordValue(error.data) ? error.data["_meta"] : undefined;

/** 没登录:ACP 规定用 -32000(auth_required)回答;连接层把错误拼成 `code: message`,也认文字里明说要认证的。 */
const isAuthError = (error: unknown): boolean =>
  error instanceof Error && /^-32000\b|\bauth(entication|orization)?\b/i.test(error.message);

/** 临时会话不该留在 agent 自己的会话列表里;agent 没声明能删/关就算了。 */
async function discardSession(
  connection: AcpConnection,
  init: InitializeResult | null,
  sessionId: string,
): Promise<void> {
  const capabilities = init?.agentCapabilities?.sessionCapabilities;
  const discard =
    capabilities?.delete !== undefined
      ? "session/delete"
      : capabilities?.close !== undefined
        ? "session/close"
        : null;
  if (discard !== null) await connection.request(discard, { sessionId }).catch(() => {});
}

/** agent 用 `category: "model"` 的 select 配置项声明模型(新协议);同一类别取排在最前的。 */
const modelOptionOf = (setup: SessionSetup | null | undefined) =>
  setup?.configOptions?.find(
    (option) =>
      option.category === "model" &&
      option.type === "select" &&
      typeof option.id === "string" &&
      option.id !== "",
  );

/** model 选项里 agent 报的当前模型;没有 model 选项或没报是 null。 */
const reportedModelOf = (setup: SessionSetup | null | undefined): string | null => {
  const current = modelOptionOf(setup)?.currentValue;
  return typeof current === "string" && current !== "" ? current : null;
};

/** 思考强度:`category: "thought_level"` 的 select(claude 的 `effort`、codex 的 `reasoning_effort`)。 */
const thoughtOptionOf = (setup: SessionSetup | null | undefined) =>
  setup?.configOptions?.find(
    (option) =>
      option.category === "thought_level" &&
      option.type === "select" &&
      typeof option.id === "string" &&
      option.id !== "",
  );

const thinkingLevelsOf = (option: ConfigOption): ThinkingLevelInfo[] => {
  const seen = new Set<string>();
  return flattenChoices(option).flatMap((choice) => {
    if (choice.value === "" || seen.has(choice.value)) return [];
    seen.add(choice.value);
    const name = choice.name?.trim();
    const description = choice.description?.trim();
    return [
      {
        id: choice.value,
        ...(name ? { name } : {}),
        ...(description ? { description } : {}),
      },
    ];
  });
};

/** 正整数或 null(`finiteNumber` 之外再排除 0 和负数)。 */
const positiveNumber = (value: unknown): number | null => {
  const n = finiteNumber(value);
  return n === undefined || n <= 0 ? null : n;
};

/** grok 模型 `_meta` 里的扩展能力(2.0.25 实测 probe);不是这些字段就全是 null。 */
interface GrokModelMeta {
  /** 默认上下文大小(`totalContextTokens`)。 */
  readonly totalContextTokens: number | null;
  /** 可选上下文档位(升序去重);没有就是 null。 */
  readonly contextWindows: number[] | null;
  /** 当前选中的窗口;选默认值(或没选)时是 null。 */
  readonly contextWindow: number | null;
  /** fast 开关的档位(如 Standard / Fast);模型不支持就是 null。 */
  readonly speeds: ThinkingLevelInfo[] | null;
}

const EMPTY_GROK_META: GrokModelMeta = {
  totalContextTokens: null,
  contextWindows: null,
  contextWindow: null,
  speeds: null,
};

/** 解析 grok 模型 `_meta` 里的扩展字段。 */
function grokModelMeta(meta: unknown): GrokModelMeta {
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) return EMPTY_GROK_META;
  const record = meta as Record<string, unknown>;
  const rawWindows = record["contextWindows"];
  const windows = Array.isArray(rawWindows)
    ? [...new Set(rawWindows.map(positiveNumber).filter((n): n is number => n !== null))].sort(
        (a, b) => a - b,
      )
    : [];
  let speeds: ThinkingLevelInfo[] | null = null;
  const rawOptions = record["modelOptions"];
  if (Array.isArray(rawOptions)) {
    const fast = rawOptions.find(
      (entry): entry is Record<string, unknown> =>
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        (entry as Record<string, unknown>)["id"] === "fast",
    );
    const values = fast?.["values"];
    if (Array.isArray(values)) {
      const levels = values.flatMap((value) => {
        if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
        const choice = value as Record<string, unknown>;
        const id = typeof choice["value"] === "string" ? choice["value"] : "";
        if (id === "") return [];
        const name = typeof choice["name"] === "string" ? choice["name"].trim() : "";
        return [{ id, ...(name === "" ? {} : { name }) }];
      });
      if (levels.length > 0) speeds = levels;
    }
  }
  return {
    totalContextTokens: positiveNumber(record["totalContextTokens"]),
    contextWindows: windows.length > 0 ? windows : null,
    contextWindow: positiveNumber(record["contextWindow"]),
    speeds,
  };
}

/** 当前模型的 grok `_meta`;没有 models 状态、或模型没有 grok 扩展字段就是 null。 */
function grokCurrentModelMeta(setup: SessionSetup | null | undefined): GrokModelMeta | null {
  const models = setup?.models;
  if (models === null || models === undefined) return null;
  const current = models.availableModels?.find((m) => m.modelId === models.currentModelId);
  if (current === undefined) return null;
  const meta = grokModelMeta(current._meta);
  return meta.totalContextTokens === null &&
    meta.contextWindows === null &&
    meta.contextWindow === null &&
    meta.speeds === null
    ? null
    : meta;
}

/**
 * 速度档:`category: "speed"` 的 select(codex-acp 2.16 的 `fast-mode`:Standard / Fast / Ultrafast,
 * 当前模型支持才有)。grok 2.0 的 fast 开关是 `category: null`、id 为 `"fast"` 的 select
 * (2.0.25 实测),只在当前模型的 `_meta.modelOptions` 声明了 fast 时才认,避免误认别的 agent
 * 同 id 的配置项。和思考强度一样只属于当前模型。
 */
const speedOptionOf = (setup: SessionSetup | null | undefined) =>
  setup?.configOptions?.find((option) => {
    if (option.type !== "select" || typeof option.id !== "string" || option.id === "") {
      return false;
    }
    if (option.category === "speed") return true;
    return option.id === "fast" && (grokCurrentModelMeta(setup)?.speeds?.length ?? 0) > 0;
  });

/** "200k"、"1M"、"200000" 这样的上下文大小写法 → token 数;认不出来就是 null。 */
export function parseTokenCount(text: string | undefined): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)(?:\s*tokens?)?$/i.exec(text?.trim() ?? "");
  if (match === null) return null;
  const unit = (match[2] ?? "").toLowerCase();
  const value = Number(match[1]) * (unit === "m" ? 1_000_000 : unit === "k" ? 1000 : 1);
  return unit === "" && value < 1000 ? null : Math.round(value);
}

/**
 * 上下文大小:`category: "model_config"`、名字或 id 里带 context、而且每个取值都是个 token 数的 select
 * (例如 claude 的 200K / 1M)。和思考强度一样只属于当前模型。
 */
const contextOptionOf = (setup: SessionSetup | null | undefined) =>
  setup?.configOptions?.find((option) => {
    if (option.category !== "model_config" || option.type !== "select") return false;
    if (typeof option.id !== "string" || !/context/i.test(`${option.id} ${option.name ?? ""}`))
      return false;
    const choices = flattenChoices(option);
    return (
      choices.length > 0 &&
      choices.every(
        (choice) => (parseTokenCount(choice.value) ?? parseTokenCount(choice.name)) !== null,
      )
    );
  });

const contextWindowsOf = (option: ConfigOption): number[] =>
  [
    ...new Set(
      flattenChoices(option).flatMap((choice) => {
        const tokens = parseTokenCount(choice.value) ?? parseTokenCount(choice.name);
        return tokens === null ? [] : [tokens];
      }),
    ),
  ].sort((a, b) => a - b);

const contextCurrentOf = (option: ConfigOption): number | null => {
  const current = typeof option.currentValue === "string" ? option.currentValue : undefined;
  const choice = flattenChoices(option).find((entry) => entry.value === current);
  return choice === undefined
    ? parseTokenCount(current)
    : (parseTokenCount(choice.value) ?? parseTokenCount(choice.name));
};

/** 摊平选项;分组选项里的每一项带上分组的显示名(没有 `name` 就用分组 id)。 */
const flattenChoices = (option: ConfigOption): Array<SelectChoice & { group?: string }> =>
  (option.options ?? []).flatMap((entry) => {
    if ("value" in entry) return [entry];
    const group = entry.name?.trim() || entry.group?.trim();
    return (entry.options ?? []).map((choice) => (group ? { ...choice, group } : choice));
  });

const modelInfo = (
  id: string,
  name: string | undefined,
  description: string | null | undefined,
  group?: string,
  meta?: Record<string, unknown>,
) => {
  const info: ModelInfo = {
    id,
    name: name?.trim() || id,
    ...(group === undefined ? {} : { group }),
  };
  const withDesc = description?.trim() ? { ...info, description: description.trim() } : info;
  // Kiro 的模型选项在 `_meta.kiro` 里带消耗倍率(rateMultiplier + rateUnit，3.13.0 实测)。
  const kiro = isRecordValue(meta) ? meta["kiro"] : undefined;
  const multiplier = isRecordValue(kiro) ? kiro["rateMultiplier"] : undefined;
  const unit = isRecordValue(kiro) ? kiro["rateUnit"] : undefined;
  if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0)
    return withDesc;
  const tier: "low" | "medium" | "high" =
    multiplier > 1 ? "high" : multiplier > 0.3 ? "medium" : "low";
  return {
    ...withDesc,
    pricing: {
      multiplier,
      ...(typeof unit === "string" && unit !== "" ? { multiplierUnit: unit } : {}),
      tier,
    },
  };
};

/** 读出 agent 声明的模型:优先 `configOptions` 里的 model 选项,否则用旧的 `models` 状态。 */
export function acpModelCatalog(setup: SessionSetup | null | undefined): ModelCatalog {
  const option = modelOptionOf(setup);
  const candidates: ModelInfo[] =
    option !== undefined
      ? flattenChoices(option).map((c) =>
          modelInfo(c.value, c.name, c.description, c.group, c._meta),
        )
      : (setup?.models?.availableModels ?? []).map((m) =>
          modelInfo(m.modelId, m.name, m.description),
        );
  const seen = new Set<string>();
  const unique = candidates
    .filter((m) => m.id !== "" && !seen.has(m.id) && seen.add(m.id))
    .slice(0, MAX_MODELS);
  const current =
    option !== undefined
      ? typeof option.currentValue === "string"
        ? option.currentValue
        : null
      : (setup?.models?.currentModelId ?? null);
  // 强度和上下文大小的选项只属于当前模型(切了模型选项会变),所以只挂在当前模型上
  const thought = thoughtOptionOf(setup);
  const thinkingLevels = thought === undefined ? [] : thinkingLevelsOf(thought);
  const contextOption = contextOptionOf(setup);
  const contextWindows = contextOption === undefined ? [] : contextWindowsOf(contextOption);
  const contextWindow = contextOption === undefined ? null : contextCurrentOf(contextOption);
  const speed = speedOptionOf(setup);
  const speeds = speed === undefined ? [] : thinkingLevelsOf(speed);
  const capabilities = {
    ...(thinkingLevels.length === 0 ? {} : { thinkingLevels }),
    ...(speeds.length === 0 ? {} : { speeds }),
    ...(contextWindows.length === 0 ? {} : { contextWindows }),
    ...(contextWindow === null ? {} : { contextWindow }),
  };
  // grok 在模型列表 `_meta` 里给每个模型带上下文大小(2.0 起还有可选档位 `contextWindows`、
  // 当前选中档 `contextWindow` 和 fast 开关 `modelOptions`),和 model 选项可以同时存在;
  // 按 id 合进每个模型自己的能力。配置项推导的能力只属于当前模型、优先级不变
  const metaById = new Map<string, GrokModelMeta>();
  for (const entry of setup?.models?.availableModels ?? []) {
    if (entry.modelId !== "") metaById.set(entry.modelId, grokModelMeta(entry._meta));
  }
  const models = unique.map((model) => {
    const meta = metaById.get(model.id) ?? EMPTY_GROK_META;
    const optionCaps =
      model.id === current && Object.keys(capabilities).length > 0 ? capabilities : undefined;
    // 选过窗口时 `contextWindow` 是当前档,`totalContextTokens` 仍是默认值
    const size = meta.contextWindow ?? meta.totalContextTokens;
    const caps = {
      ...(meta.contextWindows !== null ? { contextWindows: meta.contextWindows } : {}),
      ...(size !== null ? { contextWindow: size } : {}),
      ...(meta.speeds !== null ? { speeds: meta.speeds } : {}),
      ...optionCaps,
    };
    return Object.keys(caps).length === 0 ? model : { ...model, capabilities: caps };
  });
  return { models, currentId: current };
}

const hasModelInfo = (setup: SessionSetup | null | undefined): boolean =>
  modelOptionOf(setup) !== undefined || (setup?.models?.availableModels?.length ?? 0) > 0;

/**
 * 当前模型的上下文大小(grok 在模型列表 `_meta` 里报的扩展;没报是 null)。
 * 2.0 选过窗口时 `_meta.contextWindow` 是当前档、`totalContextTokens` 仍是默认值,优先取前者。
 * 只给用量圆环当分母和合成回合末用量用;档位选择见 acpModelCatalog / setContextWindow。
 */
export function acpContextSize(setup: SessionSetup | null | undefined): number | null {
  const models = setup?.models;
  if (models === null || models === undefined) return null;
  const current = typeof models.currentModelId === "string" ? models.currentModelId : null;
  for (const model of models.availableModels ?? []) {
    const meta = grokModelMeta(model._meta);
    const tokens = meta.contextWindow ?? meta.totalContextTokens;
    if (tokens === null) continue;
    if (current === null || model.modelId === current) return tokens;
  }
  return null;
}

/**
 * 会话自己报的模型 id 清单(model 选项的值 + 旧 models 状态的 id,两者可以同时存在)。
 * grok 的 `modelUsage` 键带 `-build` 后缀,靠它归一回选择器里的模型名(见 `grokModelName`)。
 */
function knownModelIdsOf(setup: SessionSetup | null | undefined): ReadonlySet<string> {
  const ids = new Set<string>();
  const option = modelOptionOf(setup);
  if (option !== undefined) {
    for (const choice of flattenChoices(option)) if (choice.value !== "") ids.add(choice.value);
  }
  for (const model of setup?.models?.availableModels ?? []) {
    if (model.modelId !== "") ids.add(model.modelId);
  }
  return ids;
}

/** 把会话切到指定模型:有 model 配置项就改它,否则用旧的 `session/set_model`。agent 不认识会报错,由调用方处理。 */
async function switchModel(
  connection: AcpConnection,
  sessionId: string,
  configId: string | undefined,
  model: string,
): Promise<SessionSetup | null> {
  if (configId === undefined) {
    await connection.request("session/set_model", { sessionId, modelId: model });
    return null;
  }
  // 响应是完整的新 configOptions(强度选项会随模型变)
  return connection.request<SessionSetup | null>("session/set_config_option", {
    sessionId,
    configId,
    value: model,
  });
}

interface AuthStatusResult {
  readonly state?: string;
  readonly accounts?: ReadonlyArray<{
    readonly label?: string;
    readonly description?: string;
    readonly email?: string;
    readonly active?: boolean;
  }> | null;
}

/** 没登录的说明:列出 agent 声明的登录方式。 */
const notSignedIn = (init: InitializeResult | null): string => {
  const methods = (init?.authMethods ?? []).flatMap((method) =>
    method.name?.trim() ? [method.name.trim()] : [],
  );
  return methods.length === 0
    ? "The agent is not signed in."
    : `The agent is not signed in (${methods.join(", ")}).`;
};

/**
 * Antigravity 在 `session/new` 响应的 `_meta.antigravity.tier` 里报账号的套餐(`{ name: "Google AI Pro", id,
 * upgradeUri }`;用 API key 登录的没有);它没有 `auth/status`,这是唯一能拿到账号信息的地方。
 */
export function antigravityTierOf(meta: unknown): string | undefined {
  const antigravity = isRecordValue(meta) ? meta["antigravity"] : undefined;
  const tier = isRecordValue(antigravity) ? antigravity["tier"] : undefined;
  const name = isRecordValue(tier) ? tier["name"] : undefined;
  return typeof name === "string" && name.trim() !== "" ? name.trim() : undefined;
}

/**
 * agent 实现了 `auth/status` 时直接问它(不用开会话,后台检查也能用):
 * 有些 agent 没登录也照样建得起会话(例如凭据只在发第一条消息时才用到),只靠建会话会误报"已登录"。
 * `unknown` 或问不出来返回 null,由调用方退回别的办法。
 */
async function readAuthStatus(
  connection: AcpConnection,
  init: InitializeResult | null,
): Promise<Pick<ProviderInspection, "auth" | "account" | "message"> | null> {
  if (init?.agentCapabilities?.auth?.status == null) return null;
  let result: AuthStatusResult | null;
  try {
    result = await connection.request<AuthStatusResult | null>("auth/status", {});
  } catch {
    return null;
  }
  if (result?.state === "unauthenticated")
    return { auth: "unauthenticated", message: notSignedIn(init) };
  if (result?.state !== "authenticated") return null;
  const accounts = result.accounts ?? [];
  const account = accounts.find((candidate) => candidate.active === true) ?? accounts[0];
  const email = account?.email?.trim() ?? "";
  const rawLabel = account?.label?.trim() ?? "";
  const description = account?.description?.trim() ?? "";
  const label = email !== "" ? email : rawLabel;
  if (label === "") return { auth: "authenticated" };
  const detail = [description, rawLabel !== "" && rawLabel !== label ? rawLabel : ""]
    .filter(Boolean)
    .join(" · ");
  return {
    auth: "authenticated",
    account: { label, ...(detail === "" ? {} : { detail }) },
  };
}

const MAX_SUGGESTION_CHARS = 500;
const PLACEHOLDER_SUGGESTION = /^(?:_?\(no suggestion\)_?|<[^>]*\/?>)$/i;

/**
 * `prompt_suggestions_update` 里的第一条建议的文字;空列表(撤回)、空白、占位符(`_(no suggestion)_`、
 * 光秃秃的标签)和过长的(截断了反而误导)都当作没有。
 */
export function promptSuggestionOf(update: SessionUpdate): string | null {
  const first = update.suggestions?.[0];
  const text = (first?.prompt ?? [])
    .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("")
    .trim();
  return text === "" || text.length > MAX_SUGGESTION_CHARS || PLACEHOLDER_SUGGESTION.test(text)
    ? null
    : text;
}

/** codex-acp 的异步提问(`_meta.codex.delivery: "async"`):它问完接着干活,答案之后作为插话或新的一轮送回去。 */
function isBackgroundQuestion(meta: unknown): boolean {
  const codex = isRecordValue(meta) ? meta["codex"] : undefined;
  return isRecordValue(codex) && codex["delivery"] === "async";
}

/** `notice` 的一行文字:标题,有补充就接在后面(标题自己没有句末标点时加冒号);没有标题是 null。 */
export function noticeTextOf(update: SessionUpdate): string | null {
  const title = typeof update.title === "string" ? update.title.trim() : "";
  if (title === "") return null;
  const description = typeof update.description === "string" ? update.description.trim() : "";
  if (description === "") return title;
  return /[.!?:;。！？：；]$/.test(title) ? `${title} ${description}` : `${title}: ${description}`;
}

/** `initialize` 里按 agent 打开的可选声明(见 `AcpAdapterOptions`);一次性会话一个都不开。 */
interface InitializeOptions {
  readonly promptSuggestions?: boolean;
  readonly branching?: boolean;
  readonly planUpdates?: boolean;
  readonly subagents?: boolean;
  readonly terminalOutput?: boolean;
}

async function initialize(
  connection: AcpConnection,
  { promptSuggestions, branching, planUpdates, subagents, terminalOutput }: InitializeOptions = {},
): Promise<InitializeResult | null> {
  return connection.request<InitializeResult | null>("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      // 声明了才会收到 compaction_update(否则 agent 只用一段普通文字说"压缩完了");
      // 声明了 promptSuggestions 才会收到 prompt_suggestions_update(agent 每轮多一次预测请求,所以可以关);
      // 声明了 notices,Claude 的提示(MCP 没起来、hook 的警告、换了兜底模型)才发成 notice,否则混在正文里当引用块
      // 声明了 cursors 才有 cursor_update(回退 / 分支的锚点),rewind 是原地截断(claude-agent-acp 0.118 起)
      session: {
        compaction: {},
        notices: {},
        ...(promptSuggestions ? { promptSuggestions: {} } : {}),
        ...(branching ? { cursors: {}, rewind: {} } : {}),
      },
      // 声明了表单,agent 才会把向用户提问(Claude 的 AskUserQuestion)发过来;否则它直接禁用这个工具。
      // 声明了 url,agent 才会让用户去浏览器里打开链接(MCP 服务的 OAuth 登录;没声明时 codex-acp 直接放弃登录)
      elicitation: { form: {}, url: {} },
      // 声明了 plan,codex-acp 计划模式写的计划随写随发 `plan_update`(否则写完才作为一整段回复出来)
      ...(planUpdates ? { plan: {} } : {}),
      // 声明了 subagents,codex-acp 把子 agent 当成独立的子会话报出来(`subagent_update` + 子会话自己的更新);
      // 否则子 agent 在做什么完全看不到,只有一条派出它的工具调用
      ...(subagents ? { subagents: {} } : {}),
      // Zed 的终端卡片 `_meta` 约定(deepseek-acp 只对声明了它的客户端发 `terminal_output` / `terminal_exit`,
      // 否则把命令输出降级成围栏文本块);`mergeToolStream` 已经认这套键
      ...(terminalOutput ? { _meta: { terminal_output: true } } : {}),
    },
  });
}

/** `session/new` 之类请求里额外带的 `_meta` 和 `additionalDirectories`。 */
type SessionParams = { readonly _meta?: unknown; readonly additionalDirectories?: string[] };

const acpSessionParams = (extras: SessionExtras | undefined): SessionParams => ({
  ...(extras?.meta === undefined ? {} : { _meta: extras.meta }),
  ...(extras?.additionalDirectories === undefined || extras.additionalDirectories.length === 0
    ? {}
    : { additionalDirectories: [...extras.additionalDirectories] }),
});

/** 会话额外的环境变量和参数加到要起的命令上(回放用的现成流不动)。 */
function withSpawnExtras(
  target: AcpSpawnOptions | AcpConnectionStreams,
  extras: SessionExtras | undefined,
): AcpSpawnOptions | AcpConnectionStreams {
  if (extras === undefined || !("command" in target)) return target;
  return {
    ...target,
    args: [...(target.args ?? []), ...(extras.args ?? [])],
    env: { ...target.env, ...extras.env },
  };
}

interface Resumed {
  /** `session/resume` / `session/load` 的响应;agent 没带内容时为 null。 */
  readonly setup: SessionSetup | null;
}

/**
 * 接回旧会话:agent 声明了 `session/resume` 就用它(不回放历史),否则用 `session/load`。
 * `session/load` 会先把历史当作 session/update 通知回放;这时还没有回合,通知会被忽略。
 * 失败(agent 不认识这个会话、或不支持)就返回 null,由调用方开新会话。
 */
async function tryResume(
  connection: AcpConnection,
  init: InitializeResult | null,
  sessionId: string,
  cwd: string,
  mcpServers: ReadonlyArray<unknown>,
  extra: SessionParams,
  /**
   * 能原生分支的:优先 `session/load`。Claude 只在报过东西之后才给下一个 prompt 游标,接回却不回放时
   * 接回后的第一个回合没有锚点,回退到它只能退回文字交接。
   */
  preferLoad = false,
): Promise<Resumed | null> {
  const capabilities = init?.agentCapabilities;
  const method =
    preferLoad && capabilities?.loadSession === true
      ? "session/load"
      : capabilities?.sessionCapabilities?.resume !== undefined
        ? "session/resume"
        : capabilities?.loadSession === true
          ? "session/load"
          : null;
  if (method === null) return null;
  try {
    const setup = await connection.request<SessionSetup | null>(method, {
      sessionId,
      cwd,
      mcpServers,
      ...extra,
    });
    return { setup };
  } catch {
    return null;
  }
}

/**
 * 原生分支(Session Cursors 草案;`before` 是那个回合开始时 agent 报的游标,见 `turn.anchor`)。
 * 只截断(没有 `from`):`session/load` 接回原会话(回放历史,截完后下一个 prompt 才有游标),再 `session/rewind`
 * 原地截掉,会话 id 和之前回合的游标都不变;agent 没有这个方法(claude-agent-acp 0.118 之前)或不肯(游标在最近
 * 一次压缩之前)就关掉它,退回 `session/fork` 在游标处复制一份。复制(`from`,可带 `before`)用 `session/fork`,
 * 再 `session/load` 新会话回放。复制出来的会话消息 id 都是新的,之前回合的游标在它上面不再认(回退到那里会退回文字交接)。
 * 做不到是 null,由调用方开新会话。
 */
async function openBranch(
  connection: AcpConnection,
  init: InitializeResult | null,
  branch: { readonly from?: string; readonly before?: string },
  resume: string | undefined,
  cwd: string,
  mcpServers: ReadonlyArray<unknown>,
  extra: SessionParams,
): Promise<{ readonly sessionId: string; readonly setup: SessionSetup | null } | null> {
  const capabilities = init?.agentCapabilities;
  const canLoad = capabilities?.loadSession === true;
  const load = (sessionId: string) =>
    connection.request<SessionSetup | null>("session/load", {
      sessionId,
      cwd,
      mcpServers,
      ...extra,
    });
  const fork = async (sessionId: string) => {
    if (capabilities?.sessionCapabilities?.fork === undefined) return null;
    try {
      const forked = await connection.request<(SessionSetup & { sessionId?: unknown }) | null>(
        "session/fork",
        {
          sessionId,
          cwd,
          mcpServers,
          ...extra,
          ...(branch.before === undefined ? {} : { cursorId: branch.before }),
        },
      );
      if (typeof forked?.sessionId !== "string" || forked.sessionId === "") return null;
      // fork 开好的会话已经能用;接一次只为回放历史,接不上就算了
      const loaded = canLoad ? await load(forked.sessionId).catch(() => null) : null;
      return { sessionId: forked.sessionId, setup: loaded ?? forked };
    } catch {
      return null;
    }
  };
  if (branch.from !== undefined) return fork(branch.from);
  if (resume === undefined || branch.before === undefined || !canLoad) return null;
  let setup: SessionSetup | null;
  try {
    setup = await load(resume);
  } catch {
    // 原会话接不回来,复制也找不到它
    return null;
  }
  try {
    await connection.request("session/rewind", { sessionId: resume, cursorId: branch.before });
    return { sessionId: resume, setup };
  } catch {
    if (capabilities?.sessionCapabilities?.close !== undefined)
      await connection.request("session/close", { sessionId: resume }).catch(() => {});
    return fork(resume);
  }
}

/**
 * 会话建好后切到线程选的模型。接回的会话不一定还停在当初选的模型;agent 没说它当前是哪个,
 * 就当作不是,总会切一次(切到同一个模型对 agent 无害)。
 *
 * 响应里有配置项却没有 model 配置项(也没有旧的 `models` 状态)时,先等 agent 用 `config_option_update`
 * 补上(见 `LATE_MODEL_OPTION_MS`),再用 `session/set_config_option` 切;等不到才退回 `session/set_model`。
 */
async function withModel(
  connection: AcpConnection,
  sessionId: string,
  resumed: boolean,
  setup: SessionSetup | null,
  model: string | undefined,
  discard?: () => Promise<void>,
  early: EarlyUpdates = new EarlyUpdates(),
  /** `early` 里前这么多条是建会话(含 `session/load` 回放历史)期间到的。 */
  earlySetup = 0,
): Promise<AcpSession> {
  let latest = setup;
  if (
    model !== undefined &&
    !hasModelInfo(setup) &&
    setup?.models == null &&
    (setup?.configOptions?.length ?? 0) > 0
  ) {
    const late = await early.find(
      (update) =>
        update.sessionUpdate === "config_option_update" &&
        (earlySessionOf.get(update) ?? sessionId) === sessionId &&
        modelOptionOf({ configOptions: update.configOptions ?? null }) !== undefined,
      LATE_MODEL_OPTION_MS,
    );
    if (late?.configOptions) latest = { ...setup, configOptions: late.configOptions };
  }
  const configId = modelOptionOf(latest)?.id;
  let current = hasModelInfo(latest) ? acpModelCatalog(latest).currentId : null;
  if (model !== undefined && model !== current) {
    const after = await switchModel(connection, sessionId, configId, model);
    // 响应是完整的新 configOptions,但不一定带模型列表:留着旧的,免得丢掉 `_meta` 里的上下文大小
    if (after?.configOptions) {
      latest = { ...latest, ...after, models: after.models ?? latest?.models ?? null };
      // 在这之前到的配置是切模型之前的状态,重放会把模型和强度改回去
      for (const update of early.list)
        if (update.sessionUpdate === "config_option_update") supersededEarly.add(update);
    }
    current = model;
  }
  return new AcpSession(
    connection,
    sessionId,
    resumed,
    configId,
    current,
    latest,
    discard,
    early.list,
    earlySetup,
  );
}

export function createAcpAdapter(options: AcpAdapterOptions): ProviderAdapter {
  return {
    id: "acp",
    capabilities: {
      ...(options.goalStop === undefined ? {} : { goals: true }),
      approvals: true,
      ...(options.branching === undefined || options.branching === false
        ? {}
        : { branching: true }),
    },
    async openSession({
      cwd,
      resume,
      branch,
      mcpServers,
      model,
      thinkingLevel,
      contextWindow,
      runtimeMode,
      planMode,
      ephemeral,
      pickModel,
      extras: extrasOf,
    }) {
      const extras = ephemeral === true ? undefined : await extrasOf?.();
      const connection = new AcpConnection(withSpawnExtras(options.connect(cwd), extras));
      const sessionParams = acpSessionParams(extras);
      // 会话对象建好之前到的通知(命令列表、用量、配置)先存着,建好后交给它
      const early = new EarlyUpdates();
      connection.onNotification((message) => {
        const params = message.params as
          | { sessionId?: unknown; update?: SessionUpdate }
          | undefined;
        const update = params?.update;
        if (message.method !== "session/update" || update === undefined) return;
        if (typeof params?.sessionId === "string") earlySessionOf.set(update, params.sessionId);
        early.push(update);
      });
      try {
        const branching =
          options.branching !== undefined && options.branching !== false && ephemeral !== true;
        // 有游标的(不是只能整段复制的)才声明 cursors / rewind,接回时才要回放历史
        const cursors = branching && options.branching === true;
        const init = await initialize(connection, {
          promptSuggestions: ephemeral !== true && options.promptSuggestions?.() === true,
          branching: cursors,
          planUpdates: options.planUpdates === true,
          subagents: ephemeral !== true && options.subagents === true,
          terminalOutput: options.terminalOutput === true,
        });
        // agent 声明支持的传输方式才传(stdio 是基线);一次性会话不接 MCP
        const mcpOptions = options.mcpSse === false ? { sse: false } : {};
        const capabilities = init?.agentCapabilities?.mcpCapabilities;
        const mcp =
          ephemeral !== true && mcpServers !== undefined
            ? acpMcpServers(
                mcpServers(acpMcpTransports(capabilities, mcpOptions)),
                capabilities,
                mcpOptions,
              )
            : [];
        // 要分支的:做不到就开新会话,不能接回原会话(它还带着要丢掉的回合)
        const reopened =
          branching && branch !== undefined
            ? await openBranch(connection, init, branch, resume, cwd, mcp, sessionParams)
            : resume === undefined || ephemeral === true
              ? null
              : await tryResume(connection, init, resume, cwd, mcp, sessionParams, cursors).then(
                  (resumed) =>
                    resumed === null ? null : { sessionId: resume, setup: resumed.setup },
                );
        let session: AcpSession;
        if (reopened !== null)
          session = await withModel(
            connection,
            reopened.sessionId,
            true,
            reopened.setup,
            model,
            undefined,
            early,
            early.list.length,
          );
        else {
          const created = await connection.request<SessionSetup & { sessionId: string }>(
            "session/new",
            { cwd, mcpServers: mcp, ...sessionParams },
          );
          session = await withModel(
            connection,
            created.sessionId,
            false,
            created,
            model ?? pickModel?.(acpModelCatalog(created)),
            ephemeral === true
              ? () => discardSession(connection, init, created.sessionId)
              : undefined,
            early,
            early.list.length,
          );
        }
        // 强度只是尽力而为:agent 不接受就保持它的默认,回合开始前调用方会再试一次并提示
        if (thinkingLevel !== undefined)
          await session.setThinkingLevel(thinkingLevel).catch(() => {});
        if (contextWindow !== undefined)
          await session.setContextWindow(contextWindow).catch(() => {});
        session.acceptsImages = init?.agentCapabilities?.promptCapabilities?.image === true;
        session.steeringSupported = ephemeral !== true && init?._meta?.steering?.supported === true;
        session.promptQueueingSupported =
          ephemeral !== true &&
          (init?.agentCapabilities?._meta?.qoder?.promptQueueing === true ||
            init?.agentCapabilities?._meta?.factory?.promptWhileRunning === true);
        session.titleSupported =
          ephemeral !== true && init?.agentCapabilities?.sessionCapabilities?.title != null;
        session.turnUsage = options.turnUsage;
        if (ephemeral !== true && options.droidSessionsDir !== undefined)
          session.droidUsage = createDroidUsageTracker(
            options.droidSessionsDir,
            session.nativeSessionId,
            reopened === null || branch?.from !== undefined,
          );
        session.quietTurns = ephemeral !== true && options.quietTurns === true;
        session.goalStop = ephemeral !== true ? options.goalStop : undefined;
        session.vibeCompaction = ephemeral !== true && options.vibeCompaction === true;
        session.kiroAutopilot = ephemeral !== true && options.kiroAutopilot === true;
        session.modePersistsGlobally = ephemeral !== true && options.modePersistsGlobally === true;
        session.imageFileResults = ephemeral !== true ? options.imageFileResults : undefined;
        session.kiroContext = ephemeral !== true && options.kiroContext === true;
        session.kiroCredits = ephemeral !== true && options.kiroCredits === true;
        session.qoderCredits = ephemeral !== true && options.qoderCredits === true;
        const contextInspect = options.contextInspect;
        if (contextInspect !== undefined)
          session.inspectContext = () =>
            session.probeContext(
              contextInspect === "omp-text" ? parseContextReport : parseContextMarkdown,
            );
        else if (session.kiroContext)
          // Kiro 主动推送 breakdown,inspectContext 直接返回缓存的最新一份
          session.inspectContext = () => Promise.resolve(session.kiroContextCache);
        session.cwd = cwd;
        // 权限模式:请求按它处理立刻生效;原生模式切不过去也不影响开会话(回合开始前调用方会再试一次并提示)
        if (runtimeMode !== undefined) await session.setRuntimeMode(runtimeMode).catch(() => {});
        if (planMode === true) await session.setPlanMode(true).catch(() => {});
        return session;
      } catch (error) {
        connection.close();
        throw error;
      }
    },
    async listModels({ cwd }) {
      const connection = new AcpConnection(options.connect(cwd));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        connection.close();
      }, LIST_MODELS_TIMEOUT_MS);
      try {
        const init = await initialize(connection);
        // 能不建会话就问到配置项的(`session/options`)先这么问;没有模型信息、出错再开一个会话
        if (init?.agentCapabilities?.sessionCapabilities?.options != null) {
          const options = await connection
            .request<SessionSetup | null>("session/options", { cwd })
            .catch(() => null);
          if (hasModelInfo(options)) return acpModelCatalog(options);
        }
        const created = await connection.request<SessionSetup & { sessionId: string }>(
          "session/new",
          { cwd, mcpServers: [] },
        );
        await discardSession(connection, init, created.sessionId);
        return acpModelCatalog(created);
      } catch (error) {
        throw timedOut
          ? new Error(`Listing models timed out after ${LIST_MODELS_TIMEOUT_MS}ms.`)
          : error;
      } finally {
        clearTimeout(timer);
        connection.close();
      }
    },
    async listCommands({ cwd }) {
      const connection = new AcpConnection(options.connect(cwd));
      // 在回调里赋值:别让 TS 把它收窄成 null
      let commands = null as SlashCommandInfo[] | null;
      let announced: () => void = () => {};
      connection.onNotification((message) => {
        const update = (message.params as { update?: SessionUpdate } | undefined)?.update;
        if (
          message.method !== "session/update" ||
          update?.sessionUpdate !== "available_commands_update"
        )
          return;
        commands = acpSlashCommands(update.availableCommands);
        announced();
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        connection.close();
      }, LIST_MODELS_TIMEOUT_MS);
      try {
        const init = await initialize(connection);
        const created = await connection.request<{ sessionId: string }>("session/new", {
          cwd,
          mcpServers: [],
        });
        if (commands === null)
          await new Promise<void>((resolve) => {
            const grace = setTimeout(resolve, COMMANDS_GRACE_MS);
            announced = () => {
              clearTimeout(grace);
              resolve();
            };
          });
        await discardSession(connection, init, created.sessionId);
        return commands ?? [];
      } catch (error) {
        throw timedOut
          ? new Error(`Listing commands timed out after ${LIST_MODELS_TIMEOUT_MS}ms.`)
          : error;
      } finally {
        clearTimeout(timer);
        connection.close();
      }
    },
    async inspect({ cwd, deep }): Promise<ProviderInspection> {
      const connection = new AcpConnection(options.connect(cwd));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        connection.close();
      }, INSPECT_TIMEOUT_MS);
      try {
        const init = await initialize(connection);
        const version = agentVersionOf(init);
        const reported = await readAuthStatus(connection, init);
        if (reported !== null) return { version, ...reported };
        if (!deep) return { version, auth: "unknown" };
        try {
          const created = await connection.request<{ sessionId: string; _meta?: unknown }>(
            "session/new",
            { cwd, mcpServers: [] },
          );
          await discardSession(connection, init, created.sessionId);
          const tier = antigravityTierOf(created._meta);
          return {
            version,
            auth: "authenticated",
            ...(tier === undefined ? {} : { account: { label: tier } }),
          };
        } catch (error) {
          if (timedOut || !isAuthError(error)) throw error;
          return { version, auth: "unauthenticated", message: notSignedIn(init) };
        }
      } catch (error) {
        throw timedOut ? new Error(`Checking timed out after ${INSPECT_TIMEOUT_MS}ms.`) : error;
      } finally {
        clearTimeout(timer);
        connection.close();
      }
    },
  };
}

class AcpSession implements ProviderSession {
  private eventListener: (event: AdapterEvent) => void = () => {};
  private closedListeners: Array<() => void> = [];
  private closedFired = false;
  private readonly exited: Promise<void>;

  private runId: string | null = null;
  /** agent 自己发起回合的追踪(见 `acpAutonomous.ts`)和"idle 之后等一会儿再收尾"的倒计时。 */
  private autonomous: AutonomousState = freshAutonomous();
  private autoIdleTimer: ReturnType<typeof setTimeout> | null = null;
  /** 每发一个 prompt 加一:只有最新那个 prompt 的响应才改 `autonomous`。 */
  private promptSequence = 0;
  private segment = 0;
  private lastChunk: "a" | "r" | "t" | "i" | null = null;
  private readonly tools = new Map<string, ToolState>();
  /** 本回合子会话 → 派出它的工具调用(opencode,见 `launcherOf`)。 */
  private readonly childLaunchers = new Map<string, string>();
  private readonly permissions = new Map<string, PendingRequest>();
  private stopRequested = false;

  private readonly connection: AcpConnection;
  private readonly sessionId: string;

  readonly nativeSessionId: string;
  readonly resumed: boolean;
  private modelConfigId: string | undefined;
  private readonly discard: (() => Promise<void>) | undefined;
  private currentModel: string | null;
  private thoughtConfigId: string | undefined;
  private thoughtLevels: ThinkingLevelInfo[] = [];
  private thoughtCurrent: string | null = null;
  private contextWindows: number[] = [];
  private contextCurrent: number | null = null;
  private contextConfigId: string | undefined;
  private contextChoices: Array<{ value: string; tokens: number }> = [];
  /** 上下文档位没有配置项、在模型 `_meta` 里(grok 2.0):设置走 set_model 的 `_meta.contextWindow`。 */
  private contextViaModel = false;
  /** 当前模型的速度档(`speedOptionOf`);没有就是 undefined / 空。 */
  private speedConfigId: string | undefined;
  private speedLevels: ThinkingLevelInfo[] = [];
  private speedCurrent: string | null = null;
  /** 正在进行的、我们自己发起的改动(按项计数;见 `owning`)。 */
  private readonly ownedSettings: Record<OwnedSetting, number> = { model: 0, thinking: 0 };
  /** agent 上次在 model 选项里自己报的当前模型(它的写法,可能和我们传的 id 不同);用来认出它自己换了模型。 */
  private reportedModel: string | null;
  /** 已经有人在听事件了(`onEvent`);之前 agent 自己换的模型先攒在 `pendingModelChange`。 */
  private listening = false;
  private pendingModelChange: Extract<AdapterEvent, { type: "model.changed" }> | null = null;
  /**
   * 第一个回合开始前 agent 自己说的话(omp 连不上 MCP 时的提示等),第一个回合开始时作为回合里的提示交出去;
   * 同一个 `messageId` 的块拼成一条。null = 已经开始过回合,之后回合外的文字照旧丢掉。
   */
  private preamble: string[] | null = [];
  private preambleMessage: string | undefined;
  /** 正在回放建会话期间到的更新(见构造函数)。 */
  private replaying = false;
  /** 我们自己发的、回复不给用户看的本地命令(`setUltracode`)还没回来的个数。 */
  private quietPrompts = 0;
  /** agent 公布的命令里有没有 /compact、它收不收参数;null = 还没公布过。 */
  private compactCommand: { readonly input: boolean; readonly hint?: string } | null = null;
  /** agent 公布的全部命令;null = 还没公布过。 */
  private slashCommands: SlashCommandInfo[] | null = null;
  private commandsKnown = false;
  /** 会话眼下的 Ultracode 状态;null = 不知道(新会话、或强度 / 模型变过),下次 `setUltracode` 一定会发命令。 */
  private ultracodeKnown: boolean | null = null;
  private commandsListeners: Array<() => void> = [];
  private lastUsage: Extract<AdapterEvent, { type: "context.updated" }> | null = null;
  /** 最近一次 `session/prompt` 返回的 token 构成;后面的 `usage_update` 沿用它,免得命中率在回合中间消失。 */
  private lastCache: CacheUsage | undefined;
  /** 当前模型的上下文大小(grok 在模型 `_meta.totalContextTokens` 里报的;没报是 null)。 */
  private contextSize: number | null = null;
  /** 会话自己报的模型 id 清单;归一 grok `modelUsage` 键的 `-build` 后缀用(见 `grokModelName`)。 */
  private readonly knownModelIds: ReadonlySet<string>;
  /** 当前回合里每次压缩(compactionId)已经拼出来的摘要。 */
  private readonly compactions = new Map<string, { summary: string; status: string }>();
  private compactRun = false;
  /**
   * 正在进行的一轮自动重试;`retries` 是本回合第几轮(nativeKey 用)。omp 的扩展通知(`acpExtNotifications.ts`)
   * 有明确的结束;Codex 的(`acpCodexError.ts`)和 opencode 的(重试开始后)没有,`implicit`:回合又有了模型输出
   * 就算重试成功。opencode 不报最多几次,`maxAttempts` 没有。
   */
  private retry: {
    key: string;
    attempt?: number;
    maxAttempts?: number;
    error: string;
    implicit?: true;
  } | null = null;
  private retries = 0;
  /** 本回合已经作为提示发过的 Codex 错误(同一句只提示一次)。 */
  private readonly codexNotices = new Set<string>();
  /** 见过的子 agent 会话(ACP 的 subagents 草案):卡片的标题、状态、父卡片;跨回合保留(子 agent 可能在后台接着跑)。 */
  private readonly subagents = new Map<string, SubagentCard>();
  /** 本回合 `plan_update` 报过的待办清单 planId(`plan_removed` 只清它们,不管 Markdown 计划)。 */
  private readonly plans = new Set<string>();
  /** 扩展通知报的、正在进行的那次压缩的 nativeKey;`extCompactions` 是本回合第几次。 */
  private extCompaction: string | null = null;
  private extCompactions = 0;
  /**
   * 这个回合的锚点候选:回合还没有任何输出时 agent 报的游标。第一个是这条 prompt 之前的位置(Claude 收下 prompt
   * 时报);回合结束前它还会报"对话末尾"的游标,所以只有一个候选、整个回合又没有输出时分不清是哪种,不用。
   */
  private anchorCandidates: string[] = [];
  private anchorSettled = false;
  /** agent 在 `initialize` 里声明收图片(`promptCapabilities.image`);不收就只发文字。 */
  acceptsImages = false;
  /** agent 在 `initialize` 里声明了 `_session/steering`(回合中途插话)。 */
  steeringSupported = false;
  /** agent 声明了原生 prompt 排队(Qoder 的 `promptQueueing`、droid 的 `promptWhileRunning`)。 */
  promptQueueingSupported = false;
  /** 主 prompt 还没返回;Qoder prompt queueing 要等它和所有插话 prompt 都回来才收尾。 */
  private mainPromptPending = false;
  /** 用原生 prompt 排队发出去、还没返回的插话 prompt(steerId)。 */
  private readonly pendingPromptSteers = new Set<string>();
  /** 本回合 prompt 的结局;主 prompt 和插话 prompt 都回来后按它收尾。 */
  private promptOutcome: PromptOutcome | null = null;
  /** agent 在 `initialize` 里声明了 `session/set_title`。 */
  titleSupported = false;
  /** 最近一次写给 agent 的标题(同一个不重复写)。 */
  private sentTitle: string | null = null;
  /** 回合末 `usage` 要不要、怎么发成 `turn.usage`(见 `AcpAdapterOptions.turnUsage`)。 */
  turnUsage: AcpAdapterOptions["turnUsage"];
  /** 见 `AcpAdapterOptions.droidSessionsDir`。 */
  droidUsage: DroidUsageTracker | null = null;
  /** 见 `AcpAdapterOptions.quietTurns`。 */
  quietTurns = false;
  /** 见 `AcpAdapterOptions.goalStop`。 */
  goalStop: GoalStop | undefined;
  private goal: Goal | null = null;
  /** 正在调 `_session/goal`:回合的收尾等它,期间 agent 回的说明文字不进对话。 */
  private stoppingGoal = false;
  /** 见 `AcpAdapterOptions.vibeCompaction`。 */
  vibeCompaction = false;
  /** 见 `AcpAdapterOptions.kiroAutopilot`。 */
  kiroAutopilot = false;
  /** 见 `AcpAdapterOptions.kiroContext`。 */
  kiroContext = false;
  /** 见 `AcpAdapterOptions.kiroCredits`。 */
  kiroCredits = false;
  /** 见 `AcpAdapterOptions.qoderCredits`。 */
  qoderCredits = false;
  /** 见 `AcpAdapterOptions.modePersistsGlobally`。 */
  modePersistsGlobally = false;
  /** 见 `AcpAdapterOptions.imageFileResults`。 */
  imageFileResults: AcpAdapterOptions["imageFileResults"];
  /** 切成功但还没被调用方取走提示的全局持久化模式切换(开会话时切的也算)。 */
  private pendingGlobalModeSwitch: RuntimeMode | null = null;
  /** Kiro 推送的最近一份上下文构成(`kiroContext` 打开时解析 `_meta.kiro.breakdown` 缓存)。 */
  kiroContextCache: ContextBreakdownInfo | null = null;
  /**
   * vibe 的压缩卡(见 `handleVibeCompaction`):toolCallId → 卡片角色;`vibeOpenCompactions` 是还没
   * 收尾的压缩的 nativeKey(回合结束时按回合结局收尾),`vibeCheckpointKey` 是最近一张检查点卡的
   * nativeKey(摘要卡收尾时认它,两张卡合成一条压缩)。
   */
  private readonly vibeCompactionCards = new Map<string, "checkpoint" | "summary">();
  private readonly vibeOpenCompactions = new Set<string>();
  private vibeCheckpointKey: string | null = null;
  /** 当前的自发回合是靠输出认出来的(`quietTurns`),要靠安静收尾。 */
  private quietAuto = false;
  /** 最近一个回合里见过的消息 id:回合结束后才到的同一条消息的尾巴不算新的一轮。 */
  private readonly turnMessages = new Set<string>();
  /** 只给开了 `contextInspect` 的 agent 设上(见 `probeContext`)。 */
  inspectContext?: () => Promise<ContextBreakdownInfo | null>;
  /** 正在探测上下文构成:不属于回合的回复文字收进 `text`;`done` 在探测结束时兑现。 */
  private probe: { text: string; readonly done: Promise<void> } | null = null;
  /** 线程的工作目录:自动批准文件改动时判断路径在不在里面。 */
  cwd = "";
  /** 线程的权限模式;null = 不干预(权限请求都问用户)。 */
  private runtimeMode: RuntimeMode | null = null;
  /** agent 声明的模式(配置项和旧写法都留着,切换后自己更新当前值)。 */
  private modeSetup: ModeSetup = {};
  private axes: ModeAxes = { mode: null, plan: null, planId: null };
  /**
   * 会话开始时 agent 自己所处的模式:我们切走之后,没有对应原生模式的权限模式靠它回到 agent 的出厂状态。
   * 开会话时就在计划档里的,取第一个不是计划的档。
   */
  private modeBase: string | null = null;
  /** 计划和权限分开时(Codex),退出计划回到计划轴的哪一档。 */
  private planOff: string | null = null;
  /** 线程要不要计划模式(我们自己切换前先记下;agent 自己切的,在 `syncPlan` 里跟上)。 */
  private planWanted = false;

  constructor(
    connection: AcpConnection,
    sessionId: string,
    resumed: boolean,
    modelConfigId: string | undefined,
    currentModel: string | null,
    setup: SessionSetup | null,
    discard?: () => Promise<void>,
    early: ReadonlyArray<SessionUpdate> = [],
    earlySetup = 0,
  ) {
    this.connection = connection;
    this.discard = discard;
    this.modelConfigId = modelConfigId;
    this.currentModel = currentModel;
    this.reportedModel = reportedModelOf(setup);
    this.contextSize = acpContextSize(setup);
    this.knownModelIds = knownModelIdsOf(setup);
    this.applyThought(setup);
    this.applyModes(setup);
    const { mode, plan, planId } = this.axes;
    this.modeBase =
      mode === null
        ? null
        : plan === null && planId !== null && mode.current === planId
          ? firstNonPlan(mode)
          : mode.current;
    if (plan !== null)
      this.planOff =
        plan.current !== null && plan.current !== planId
          ? plan.current
          : plan.ids.includes("default")
            ? "default"
            : firstNonPlan(plan);
    this.planWanted = this.planActive();
    this.sessionId = sessionId;
    this.nativeSessionId = sessionId;
    this.resumed = resumed;
    this.exited = new Promise((resolve) => {
      connection.onExit(() => {
        this.finishTurn("failed", "Agent process exited.");
        this.fireClosed();
        resolve();
      });
    });
    // 会话建好前到的配置变化是开会话(包括切到线程选的模型)引起的,`setup` 已经是那之后的状态:不算 agent 自己换的
    this.ownedSettings.model += 1;
    this.ownedSettings.thinking += 1;
    early.forEach((update, index) => {
      // 子 agent 会话的(回放历史时 codex-acp 也会重放它们)不是这个会话的
      const owner = earlySessionOf.get(update);
      if (owner !== undefined && owner !== sessionId) return;
      if (supersededEarly.has(update)) return;
      // 建会话期间到的文字(`session/load` 回放的历史)不是开场白
      this.replaying = index < earlySetup;
      this.handleUpdate(update);
    });
    this.replaying = false;
    this.ownedSettings.model -= 1;
    this.ownedSettings.thinking -= 1;
    connection.onNotification((message) => {
      if (message.method === "elicitation/complete") {
        const id = (message.params as { elicitationId?: unknown } | undefined)?.elicitationId;
        if (typeof id === "string") this.completeUrlRequest(id);
        return;
      }
      if (message.method === "$/cancel_request") {
        const id = (message.params as { requestId?: unknown } | undefined)?.requestId;
        if (typeof id === "string" || typeof id === "number") this.withdrawRequest(String(id));
        return;
      }
      if (message.method !== "session/update") {
        const vibeRetrying = parseVibeRetrying(message.method, message.params, this.sessionId);
        if (vibeRetrying !== null) {
          this.onVibeRetrying(vibeRetrying);
          return;
        }
        const progress = parseExtProgress(message.method, message.params, this.sessionId);
        if (progress !== null) this.handleExtProgress(progress);
        return;
      }
      const params = message.params as { sessionId?: unknown; update?: SessionUpdate } | undefined;
      const update = params?.update;
      if (update === undefined) return;
      // 子 agent 会话的更新(subagents 草案)单独处理,不能当成主会话的
      if (typeof params?.sessionId === "string" && params.sessionId !== this.sessionId)
        this.handleChildUpdate(params.sessionId, update);
      else this.handleUpdate(update);
    });
    connection.onRequest((message, reply) => {
      if (message.method === "session/request_permission")
        return this.openPermission(String(message.id), message.params as PermissionParams, reply);
      const form = message.params as ElicitationFormParams | undefined;
      if (message.method === "elicitation/create" && (form?.mode ?? "form") === "form")
        return this.openQuestions(String(message.id), form ?? {}, reply);
      if (message.method === "elicitation/create" && form?.mode === "url")
        return this.openUrlRequest(
          String(message.id),
          message.params as UrlElicitationParams,
          reply,
        );
      throw new Error(`Unsupported client method: ${message.method}`);
    });
  }

  onEvent(listener: (event: AdapterEvent) => void): void {
    this.eventListener = listener;
    this.listening = true;
    // 接回会话时 agent 可能在会话建好前就报了用量
    if (this.lastUsage !== null) listener(this.lastUsage);
    const change = this.pendingModelChange;
    this.pendingModelChange = null;
    if (change !== null) listener(change);
  }

  pid(): number | null {
    return this.connection.pid;
  }

  onClosed(listener: () => void): void {
    if (this.closedFired) listener();
    else this.closedListeners.push(listener);
  }

  startTurn(
    input: {
      runId: string;
      text: string;
      images?: ReadonlyArray<{ readonly mimeType: string; readonly data: string }>;
    },
    /** 内部用:这是 `compact()` 发的压缩回合(要在发出 prompt 前就记上,回复可能马上就到)。 */
    compacting = false,
  ): void {
    // 正在探测上下文构成:等它的输出收完再发,免得两边的文字串在一起
    if (this.probe !== null) {
      void this.probe.done.then(() => this.startTurn(input, compacting));
      return;
    }
    // 排队的消息轮到时 agent 的自发回合还没收尾:先把它结束,新回合接着用这个会话
    if (this.autonomous.auto) this.finishTurn("completed", null);
    this.resetTurn(input.runId);
    this.mainPromptPending = true;
    this.compactRun = compacting;
    this.flushPreamble(input.runId);
    if ((input.images?.length ?? 0) > 0 && !this.acceptsImages)
      return this.finishTurn("failed", "The provider does not accept images.");
    this.autonomous = autonomousOnPromptStart(this.autonomous);
    const goalBefore = this.goal;
    if (this.goalStop !== undefined) this.goal = goalOnPrompt(this.goalStop, this.goal, input.text);
    // 不在追目标也要报:上层按消息文字先记过目标,这里纠正(例如带着交接历史发出去的 `/goal` 不会被当命令)
    if (this.goalStop !== undefined) this.announceGoal(input.runId, goalBefore);
    const runId = input.runId;
    const sequence = ++this.promptSequence;
    this.connection
      .request<{ stopReason?: string; usage?: unknown; _meta?: unknown }>("session/prompt", {
        sessionId: this.sessionId,
        prompt: [
          { type: "text", text: input.text },
          ...(this.acceptsImages
            ? (input.images ?? []).map((image) => ({
                type: "image",
                data: image.data,
                mimeType: image.mimeType,
              }))
            : []),
        ],
      })
      .then(
        (result) => {
          this.recordTurnUsage(result);
          // 先于下面的 runId 判断:迟到的响应消耗的也是这个 run 的 token
          this.reportTurnUsage(runId, result);
          this.reportQoderCredits(runId, result._meta);
          // prompt 的回合早已被 `idle` 交接给 agent 自己的新回合:迟到的响应不收尾别人的 run
          if (this.runId !== runId) return;
          this.mainPromptPending = false;
          this.notePromptOutcome(promptOutcomeOf(result.stopReason));
          this.finishIfPromptsSettled(runId);
        },
        (error: unknown) => {
          this.reportQoderCredits(runId, errorMeta(error));
          if (this.runId !== runId) return;
          this.mainPromptPending = false;
          this.finishTurn("failed", error instanceof Error ? error.message : String(error));
        },
      )
      .finally(() => {
        if (this.promptSequence === sequence)
          this.autonomous = autonomousOnPromptEnd(this.autonomous);
      });
  }

  private resetTurn(runId: string): void {
    this.runId = runId;
    this.segment = 0;
    this.lastChunk = null;
    this.stopRequested = false;
    this.mainPromptPending = false;
    this.pendingPromptSteers.clear();
    this.promptOutcome = null;
    this.tools.clear();
    this.childLaunchers.clear();
    this.turnMessages.clear();
    this.quietAuto = false;
    this.compactions.clear();
    this.compactRun = false;
    this.retry = null;
    this.retries = 0;
    this.codexNotices.clear();
    this.plans.clear();
    this.extCompaction = null;
    this.extCompactions = 0;
    this.vibeCompactionCards.clear();
    this.vibeOpenCompactions.clear();
    this.vibeCheckpointKey = null;
    this.anchorCandidates = [];
    this.anchorSettled = false;
  }

  /** 回合有了第一个输出(或能确定了):第一个候选就是这条 prompt 之前的游标。 */
  private settleAnchor(runId: string): void {
    if (this.anchorSettled) return;
    this.anchorSettled = true;
    const anchor = this.anchorCandidates[0];
    if (anchor !== undefined) this.emit({ type: "turn.anchor", runId, anchor });
  }

  private beginAutonomousTurn(): void {
    if (this.closedFired) {
      this.autonomous = autonomousOnAutoEnd(this.autonomous);
      return;
    }
    const runId = randomUUID();
    this.resetTurn(runId);
    this.goal = goalOnAutonomousTurn(this.goal);
    this.emit({ type: "turn.started", runId, origin: "agent" });
    if (this.goal?.live === true) this.announceGoal(runId, this.goal);
    this.flushPreamble(runId);
  }

  /**
   * 回合之外到的这条更新是不是 agent 自己续的一轮的开头(`quietTurns`):开过回合之后、不在回放 / 探测 / 本地命令里,
   * 是新的输出(文字、思考、新的工具调用),并且不是上个回合那条消息的尾巴。
   */
  private startsQuietTurn(update: SessionUpdate): boolean {
    if (
      !this.quietTurns ||
      this.preamble !== null ||
      this.replaying ||
      this.probe !== null ||
      this.quietPrompts > 0 ||
      this.closedFired
    )
      return false;
    if (typeof update.messageId === "string" && this.turnMessages.has(update.messageId))
      return false;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk":
        return update.content?.type === "text" && (update.content.text ?? "") !== "";
      case "tool_call":
        return typeof update.toolCallId === "string";
      default:
        return false;
    }
  }

  private beginQuietTurn(): void {
    this.autonomous = { ...this.autonomous, auto: true };
    this.beginAutonomousTurn();
    this.quietAuto = true;
  }

  /** 靠安静收尾的自发回合:每来一条更新重新计时;到点时还有在跑的工具或等回答的请求就接着等。 */
  private armQuietEnd(): void {
    if (this.autoIdleTimer !== null) clearTimeout(this.autoIdleTimer);
    this.autoIdleTimer = setTimeout(() => {
      this.autoIdleTimer = null;
      const busy =
        [...this.tools.values()].some((tool) => tool.status === "running") ||
        [...this.permissions.values()].some((pending) => pending.background !== true);
      if (busy && !this.stopRequested) return this.armQuietEnd();
      this.finishTurn(this.stopRequested ? "interrupted" : "completed", null);
    }, QUIET_TURN_END_MS);
  }

  /** 第一个回合开始了:把此前 agent 自己说的话作为这个回合里的提示交出去,之后不再收集。 */
  private flushPreamble(runId: string): void {
    const preamble = this.preamble;
    if (preamble === null) return;
    this.preamble = null;
    for (const text of preamble) {
      const trimmed = text.trim();
      if (trimmed !== "") this.emit({ type: "notice.added", runId, text: trimmed });
    }
  }

  private onAgentBusy(busy: boolean): void {
    const next = autonomousOnBusy(this.autonomous, busy);
    // 先收尾 prompt 的 run(此时 `auto` 还是假,finishTurn 不会碰它),再记下新状态、开自发回合
    if (next.action === "handoff") this.finishTurn("completed", null);
    this.autonomous = next.state;
    if (this.autoIdleTimer !== null) {
      clearTimeout(this.autoIdleTimer);
      this.autoIdleTimer = null;
    }
    if (next.action === "start" || next.action === "handoff") this.beginAutonomousTurn();
    else if (next.action === "settle")
      this.autoIdleTimer = setTimeout(() => {
        this.autoIdleTimer = null;
        this.finishTurn(this.stopRequested ? "interrupted" : "completed", null);
      }, AUTONOMOUS_IDLE_GRACE_MS);
  }

  /**
   * 回合结束时 agent 带回的用量。标准草案的 `usage` 只有 token 构成,走 `recordCache`;
   * grok 不发 `usage_update`,另在结果 `_meta` 里带会话用量:顶层 `totalTokens` 是回合结束时窗口里的
   * token 数(`_meta.usage.totalTokens` 在 2.0 是这一回合所有模型请求的累加,带工具调用时会成倍于
   * 真实上下文,只当旧版本没有顶层值时的兜底),`_meta.usage.costUsdTicks`(1.x;2.0 不再报金额)是
   * 10¹⁰ ticks/美元的会话累计费用。有总数才合成 `context.updated`,没报过用量的 agent(grok)靠它才有数;
   * 报过的也拿它刷新回合末的准确值。
   */
  private recordTurnUsage(result: { readonly usage?: unknown; readonly _meta?: unknown }): void {
    this.recordCache(result.usage);
    const meta = isRecordValue(result._meta) ? result._meta : null;
    const usage = isRecordValue(meta?.usage) ? meta.usage : null;
    if (usage === null) return;
    this.recordCache(usage);
    const topLevel = finiteNumber(meta?.totalTokens);
    const used =
      topLevel !== undefined && topLevel > 0 ? topLevel : finiteNumber(usage.totalTokens);
    if (used === undefined) return;
    const ticks = finiteNumber(usage.costUsdTicks);
    this.lastUsage = {
      type: "context.updated",
      used,
      size: this.contextSize,
      ...(ticks === undefined ? {} : { cost: { amount: ticks / 1e10, currency: "USD" } }),
      ...(this.lastCache === undefined ? {} : { cache: this.lastCache }),
    };
    this.emit(this.lastUsage);
  }

  /** 一个 run 只发一次:用量表按 (run, 模型) 只认第一次写入。 */
  private reportDroidUsage(runId: string): void {
    const delta = this.droidUsage?.take();
    if (delta === undefined || delta === null || delta.size === 0) return;
    this.emit({
      type: "turn.usage",
      runId,
      byModel: true,
      parts: [...delta].map(([model, tokens]) => ({ tokens, ...(model === "" ? {} : { model }) })),
    });
  }

  /** Qoder 的会话累计 credits(见 `AcpAdapterOptions.qoderCredits`);没开或读不出就不发。 */
  private reportQoderCredits(runId: string, meta: unknown): void {
    if (!this.qoderCredits) return;
    const total = parseQoderSessionCredits(meta);
    if (total === null) return;
    this.emit({
      type: "turn.credits",
      runId,
      sessionTotal: true,
      credits: [{ amount: total, unit: "credit", unitPlural: "credits" }],
    });
  }

  private reportTurnUsage(
    runId: string,
    result: { readonly usage?: unknown; readonly _meta?: unknown },
  ): void {
    if (this.turnUsage === undefined) return;
    if (this.turnUsage === "grok") {
      const grok = parseGrokUsage(result._meta, this.knownModelIds);
      const total = grok?.parts.reduce((sum, part) => sum + tokensTotal(part.tokens), 0) ?? 0;
      if (grok !== undefined && total > 0) this.emit({ type: "turn.usage", runId, ...grok });
      return;
    }
    const rows = this.turnUsage === "by-model" ? parseModelUsage(result._meta) : undefined;
    if (rows !== undefined && rows.length > 0) {
      this.emit({ type: "turn.usage", runId, byModel: true, parts: rows });
      return;
    }
    const tokens =
      this.turnUsage === "cached-input"
        ? parseCachedInputUsage(result.usage)
        : parseTurnUsage(result.usage, this.turnUsage === "separate-reasoning");
    // 一个 token 都没花的回合(还没发请求就被打断)不记:它不是一次用量
    if (tokens === undefined || tokensTotal(tokens) === 0) return;
    const model = turnUsageModel(result._meta);
    this.emit({
      type: "turn.usage",
      runId,
      byModel: false,
      parts: [{ tokens, ...(model === undefined ? {} : { model }) }],
    });
  }

  /**
   * 回合结束时 agent 带回的 `usage`(ACP 的 End-Turn Token Usage,还是草案):有不含缓存的输入数和缓存读数才记,
   * 少了哪个都算不出命中率,就当没上报。已经有用量时立刻补发一次,界面不用等下一次 `usage_update`。
   * `cached-input` 口径(vibe-acp)例外:它的输入含缓存读、`cachedReadTokens` 省略就是 0,走归一化后的解析。
   */
  private recordCache(usage: unknown): void {
    // `cached-input` 口径的输入含缓存读,命中率要按减掉后的输入算
    const cache =
      this.turnUsage === "cached-input" ? cachedInputCacheUsage(usage) : parseCacheUsage(usage);
    if (cache === undefined) return;
    this.lastCache = cache;
    if (this.lastUsage === null) return;
    this.lastUsage = { ...this.lastUsage, cache };
    this.emit(this.lastUsage);
  }
  compaction(): CompactionSupport {
    const native = this.compactCommand !== null;
    // 实现了 /compact 的 agent(Claude Code、Codex)快满时都会自己压缩
    return { native, instructions: this.compactCommand?.input === true, automatic: native };
  }

  commands(): ReadonlyArray<SlashCommandInfo> | null {
    return this.slashCommands;
  }

  whenReady(ms: number): Promise<void> {
    if (this.commandsKnown) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      timer.unref?.();
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.commandsListeners.push(done);
    });
  }

  /**
   * 发 `/compact`(agent 收参数时带上保留说明);进展走 compaction_update(omp 没有,认它回的那句话,
   * 见 `acpCompact.ts`),结束和普通回合一样。
   */
  compact(input: { runId: string; instructions?: string }): void {
    if (this.probe !== null) {
      void this.probe.done.then(() => this.compact(input));
      return;
    }
    const command = this.compactCommand;
    this.startTurn(
      {
        runId: input.runId,
        text: compactCommandText(
          COMPACT_COMMAND,
          command?.input === true ? input.instructions : undefined,
          command?.hint,
        ),
      },
      true,
    );
  }

  /**
   * 发本地命令 `/context`(Claude Code、omp 自己数、不调模型、不花 token),用 `parse` 解析它回的文字。有回合在跑、
   * 已经在探测、超时或读不懂都是 null。探测期间来的 `startTurn` / `compact` 等它结束再发;
   * Claude 收到任何 prompt 都会撤回"下一步建议",探测引起的撤回不转给上层。
   */
  async probeContext(
    parse: (text: string) => ContextBreakdownInfo | null = parseContextMarkdown,
  ): Promise<ContextBreakdownInfo | null> {
    if (this.runId !== null || this.probe !== null || this.closedFired) return null;
    let finish = () => {};
    const probe = { text: "", done: new Promise<void>((resolve) => (finish = resolve)) };
    this.probe = probe;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.connection.request("session/prompt", {
          sessionId: this.sessionId,
          prompt: [{ type: "text", text: "/context" }],
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), INSPECT_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
      return parse(probe.text);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      this.probe = null;
      finish();
    }
  }

  async setTitle(title: string): Promise<void> {
    if (!this.titleSupported || title === this.sentTitle) return;
    await this.connection.request("session/set_title", { sessionId: this.sessionId, title });
    this.sentTitle = title;
  }

  steering(): boolean {
    return this.steeringSupported || this.promptQueueingSupported;
  }

  /**
   * 发 `_session/steering`(预标准扩展,claude-agent-acp、codex-acp 等实现):`injected` 才算送进了回合。
   * 带 `idleBehavior: "promptRequired"`:回合刚好结束时 agent 不消费这条消息,也不自己另开回合,由我们照常排队。
   * Qoder 和 droid 没有这个扩展,而是原生 prompt 排队:回合中直接并发发一条 `session/prompt`,它在下一个工具结果
   * 处把消息并进当前回合(没有工具结果时作为下一轮),响应要等那条 prompt 跑完才回来,所以先按已收下处理,
   * 整轮等所有 prompt 都返回再收尾。
   */
  async steerTurn(input: {
    runId: string;
    steerId: string;
    text: string;
    images?: ReadonlyArray<{ readonly mimeType: string; readonly data: string }>;
  }): Promise<boolean> {
    const images = input.images ?? [];
    if (
      (!this.steeringSupported && !this.promptQueueingSupported) ||
      this.runId !== input.runId ||
      this.compactRun ||
      this.stopRequested ||
      this.probe !== null ||
      this.closedFired ||
      (images.length > 0 && !this.acceptsImages) ||
      // codex 把插话里的 `/goal` 当普通文字:不接,留在队列里按命令发
      (this.goalStop === "codex" && /^\/goal(\s|$)/.test(input.text))
    )
      return false;
    const prompt = [
      { type: "text", text: input.text },
      ...images.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType })),
    ];
    if (this.promptQueueingSupported && !this.steeringSupported) {
      if (this.pendingPromptSteers.has(input.steerId)) return false;
      const runId = input.runId;
      this.pendingPromptSteers.add(input.steerId);
      const pending = this.connection.request<{
        stopReason?: string;
        usage?: unknown;
        _meta?: unknown;
      }>("session/prompt", { sessionId: this.sessionId, prompt });
      // 之后的回复是在回应插话:另起一段,不接在插话前那段文字后面
      this.lastChunk = null;
      this.emit({ type: "turn.steered", runId, steerId: input.steerId });
      void pending.then(
        (result) => {
          this.recordTurnUsage(result);
          this.reportTurnUsage(runId, result);
          this.reportQoderCredits(runId, result._meta);
          if (this.runId !== runId) return;
          this.pendingPromptSteers.delete(input.steerId);
          this.notePromptOutcome(promptOutcomeOf(result.stopReason));
          this.finishIfPromptsSettled(runId);
        },
        (error: unknown) => {
          this.reportQoderCredits(runId, errorMeta(error));
          if (this.runId !== runId) return;
          this.pendingPromptSteers.delete(input.steerId);
          this.finishTurn("failed", error instanceof Error ? error.message : String(error));
        },
      );
      return true;
    }
    let result: { outcome?: unknown } | null;
    try {
      result = await this.connection.request<{ outcome?: unknown } | null>("_session/steering", {
        sessionId: this.sessionId,
        prompt,
        _meta: { steering: { idleBehavior: "promptRequired" } },
      });
    } catch {
      return false;
    }
    if (result?.outcome !== "injected") return false;
    // claude 把插话里的 `/goal` 当命令执行,codex 只当普通文字
    if (this.goalStop === "claude") {
      const before = this.goal;
      this.goal = goalOnPrompt(this.goalStop, this.goal, input.text);
      if (this.goal !== before) this.announceGoal(input.runId, before);
    }
    // 之后的回复是在回应插话:另起一段,不接在插话前那段文字后面
    if (this.runId === input.runId) this.lastChunk = null;
    this.emit({ type: "turn.steered", runId: input.runId, steerId: input.steerId });
    return true;
  }

  interruptTurn(): void {
    if (this.runId === null) return;
    this.stopRequested = true;
    this.cancelPermissions();
    try {
      this.connection.notify("session/cancel", { sessionId: this.sessionId });
    } catch {
      // 连接已关闭:turn.terminal 会由 onExit 补发
    }
  }

  async setModel(model: string): Promise<void> {
    if (model === this.currentModel) return;
    // 换模型可能带着强度一起变,CLI 会因此关掉 Ultracode:之后要重新校准
    this.ultracodeKnown = null;
    const after = await this.owning(["model", "thinking"], () =>
      switchModel(this.connection, this.sessionId, this.modelConfigId, model),
    );
    this.currentModel = model;
    if (after?.configOptions) {
      this.modelConfigId = modelOptionOf(after)?.id ?? this.modelConfigId;
      this.reportedModel = reportedModelOf(after) ?? this.reportedModel;
      this.applyThought(after);
    } else this.dropThought();
  }

  async setThinkingLevel(level: string): Promise<void> {
    const configId = this.thoughtConfigId;
    if (configId === undefined || level === this.thoughtCurrent) return;
    if (!this.thoughtLevels.some((entry) => entry.id === level)) return;
    // 改强度时 CLI 会顺手关掉 Ultracode(它的强度设置不带 ultracode):之后要重新校准
    this.ultracodeKnown = null;
    const after = await this.owning(["thinking"], () =>
      this.connection.request<SessionSetup | null>("session/set_config_option", {
        sessionId: this.sessionId,
        configId,
        value: level,
      }),
    );
    if (after?.configOptions) this.applyThought(after);
    else this.thoughtCurrent = level;
  }

  /** 我们自己在改 `keys` 这几项:请求期间 agent 报来的这几项变化是我们引起的,不当作它自己换的。 */
  private async owning<T>(keys: ReadonlyArray<OwnedSetting>, run: () => Promise<T>): Promise<T> {
    for (const key of keys) this.ownedSettings[key] += 1;
    try {
      return await run();
    } finally {
      for (const key of keys) this.ownedSettings[key] -= 1;
    }
  }

  /**
   * agent 报来的完整配置(`config_option_update`、切模式的响应):记下当前模型和强度;不是我们正在改的那项变了,
   * 就是 agent 自己换的(omp 进计划模式换计划用的模型、在 agent 里打 `/switch`、额度不够换方案),发 `model.changed`。
   */
  private observeConfig(setup: SessionSetup): void {
    const before = this.thoughtCurrent;
    const option = modelOptionOf(setup);
    if (option !== undefined) this.modelConfigId = option.id;
    // 和 agent 上次自己报的比,不和我们传的 id 比(agent 可能把名字规范成别的写法)
    const reported = reportedModelOf(setup);
    const modelId =
      reported !== null && reported !== this.reportedModel && this.ownedSettings.model === 0
        ? reported
        : undefined;
    if (reported !== null) this.reportedModel = reported;
    if (modelId !== undefined) this.currentModel = modelId;
    this.applyThought(setup);
    const thinkingLevel =
      this.ownedSettings.thinking === 0 &&
      this.thoughtCurrent !== null &&
      this.thoughtCurrent !== "" &&
      this.thoughtCurrent !== before
        ? this.thoughtCurrent
        : undefined;
    if (modelId === undefined && thinkingLevel === undefined) return;
    // CLI 换模型或强度时会顺手关掉 Ultracode
    this.ultracodeKnown = null;
    const event = {
      type: "model.changed" as const,
      ...(modelId === undefined ? {} : { modelId }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    };
    // 开会话期间(切计划模式等)就换了:还没人监听,留到 `onEvent` 再交出去
    if (this.listening) this.emit(event);
    else this.pendingModelChange = { ...this.pendingModelChange, ...event };
  }

  /**
   * 发 `/effort ultracode on|off`(没有回合时 agent 的回复文字会被丢掉,这条命令不花 token)。
   * 每个会话第一次一定发(用户可能在设置文件里开着,不能假设是关的),之后只在状态变了、
   * 或强度 / 模型变过(CLI 会顺手关掉它)时才发。
   */
  async setUltracode(on: boolean): Promise<void> {
    if (!ultracodeSupported(this.slashCommands, this.thoughtLevels)) return;
    if (this.ultracodeKnown === on) return;
    this.quietPrompts += 1;
    try {
      await this.owning(["thinking"], () =>
        this.connection.request("session/prompt", {
          sessionId: this.sessionId,
          prompt: [{ type: "text", text: ultracodeCommand(on) }],
        }),
      );
    } finally {
      this.quietPrompts -= 1;
    }
    this.ultracodeKnown = on;
  }

  async setContextWindow(tokens: number): Promise<void> {
    if (tokens === this.contextCurrent) return;
    const configId = this.contextConfigId;
    if (configId === undefined) {
      // grok 2.0:没有 context 配置项,档位在模型 `_meta` 里,走 set_model 的 `_meta.contextWindow`
      // (2.0.25 实测:按模型声明的 contextWindows 校验、会话级、不重置 fast / 强度)
      if (!this.contextViaModel) return;
      const modelId = this.currentModel;
      if (modelId === null || !this.contextWindows.includes(tokens)) return;
      await this.owning(["thinking"], () =>
        this.connection.request("session/set_model", {
          sessionId: this.sessionId,
          modelId,
          _meta: { contextWindow: tokens },
        }),
      );
      this.contextCurrent = tokens;
      return;
    }
    const choice = this.contextChoices.find((entry) => entry.tokens === tokens);
    if (choice === undefined) return;
    const after = await this.owning(["thinking"], () =>
      this.connection.request<SessionSetup | null>("session/set_config_option", {
        sessionId: this.sessionId,
        configId,
        value: choice.value,
      }),
    );
    if (after?.configOptions) this.applyThought(after);
    else this.contextCurrent = tokens;
  }

  async setSpeed(speed: string): Promise<void> {
    const configId = this.speedConfigId;
    if (configId === undefined || speed === this.speedCurrent) return;
    if (!this.speedLevels.some((entry) => entry.id === speed)) return;
    const after = await this.owning(["thinking"], () =>
      this.connection.request<SessionSetup | null>("session/set_config_option", {
        sessionId: this.sessionId,
        configId,
        value: speed,
      }),
    );
    if (after?.configOptions) this.applyThought(after);
    else this.speedCurrent = speed;
  }

  async setRuntimeMode(mode: RuntimeMode): Promise<void> {
    // 权限请求的处理先生效,再去切原生模式(原生模式切失败也不该让后面的请求没人管)
    this.runtimeMode = mode;
    // Kiro 的权限控制是独立的 `autopilot` 配置项,不在 mode 轴上(3.13.0 实测)
    if (this.kiroAutopilot) await this.setKiroAutopilot(mode);
    const axis = this.axes.mode;
    if (axis === null) return;
    // 计划和权限在同一组、正在计划:先不动,退出计划时再切到权限对应的档
    if (this.planShared() && (this.planWanted || this.planActive())) return;
    const target = this.permissionTarget();
    if (target !== null) {
      const switched = await this.switchAxis(axis, target);
      // 切成功且这个 agent 的模式是全局持久化的:记下待提示(开会话时切的也算,调用方回合开始时取)
      if (switched && this.modePersistsGlobally) this.pendingGlobalModeSwitch = mode;
    }
  }

  /** 取走并清空待提示的全局持久化模式切换;没有就 null。见 `AcpAdapterOptions.modePersistsGlobally`。 */
  consumeGlobalModeSwitch(): RuntimeMode | null {
    const mode = this.pendingGlobalModeSwitch;
    this.pendingGlobalModeSwitch = null;
    return mode;
  }

  /** Kiro 的 `autopilot` 配置项:on = 自动执行,off = 改文件前问用户。没有这个配置项就跳过。 */
  private async setKiroAutopilot(mode: RuntimeMode): Promise<void> {
    const option = this.modeSetup.configOptions?.find(
      (entry) => entry.id === KIRO_AUTOPILOT_CONFIG_ID && entry.type === "select",
    );
    if (option?.id === undefined) return;
    const value = kiroAutopilotValue(mode);
    if (option.currentValue === value) return;
    try {
      const after = await this.connection.request<SessionSetup | null>(
        "session/set_config_option",
        {
          sessionId: this.sessionId,
          configId: option.id,
          value,
        },
      );
      if (after?.configOptions)
        this.setModes({ ...this.modeSetup, configOptions: after.configOptions });
    } catch {
      // 切不过去不阻塞回合,客户端策略照常兜底
    }
  }

  async setPlanMode(on: boolean): Promise<void> {
    this.planWanted = on;
    const { mode, plan, planId } = this.axes;
    if (planId === null) return;
    if (plan !== null) {
      const target = on ? planId : this.planOff;
      if (target !== null) await this.switchAxis(plan, target);
      return;
    }
    if (mode === null) return;
    const target = on ? planId : this.permissionTarget();
    if (target !== null) await this.switchAxis(mode, target);
  }

  planMode(): PlanModeSupport {
    return this.axes.planId === null ? "none" : "native";
  }

  /**
   * 会话声明的模式里有没有分类器审批档(Mistral Vibe 的 `smart-approve`；Factory Droid 的 `auto-medium`，
   * 0.233.0 实测；Qoder CLI 的 `auto`，1.1.86 实测)。
   */
  smartApprove(): boolean {
    const ids = this.axes.mode?.ids ?? [];
    return (
      ids.includes("smart-approve") ||
      (isFactoryModeSet(ids) && ids.includes("auto-medium")) ||
      (isQoderModeSet(ids) && ids.includes("auto"))
    );
  }

  /** 计划档和权限档在同一组里(Claude、Gemini、Droid 等):进计划就离开了权限档。 */
  private planShared(): boolean {
    return this.axes.plan === null && this.axes.planId !== null;
  }

  private planActive(): boolean {
    const { mode, plan, planId } = this.axes;
    return planId !== null && (plan ?? mode)?.current === planId;
  }

  /** 权限模式对应的原生档;没有对应的就回到 agent 开会话时的模式(比如从 full-access 回到受监督)。 */
  private permissionTarget(): string | null {
    const axis = this.axes.mode;
    if (axis === null) return null;
    return (
      (this.runtimeMode === null ? undefined : nativeModeId(this.runtimeMode, axis.ids)) ??
      this.modeBase
    );
  }

  private async switchAxis(axis: ModeAxis, value: string): Promise<boolean> {
    if (value === axis.current || !axis.ids.includes(value)) return false;
    if (axis.configId === undefined) {
      await this.connection.request("session/set_mode", {
        sessionId: this.sessionId,
        modeId: value,
      });
      this.setModes(withAxisCurrent(this.modeSetup, axis, value));
      return true;
    }
    const after = await this.connection.request<SessionSetup | null>("session/set_config_option", {
      sessionId: this.sessionId,
      configId: axis.configId,
      value,
    });
    this.setModes(
      after?.configOptions
        ? { ...this.modeSetup, configOptions: after.configOptions }
        : withAxisCurrent(this.modeSetup, axis, value),
    );
    // 切模式可能让 agent 换了模型(omp 进计划模式换成计划用的模型)
    if (after?.configOptions) this.observeConfig(after);
    return true;
  }

  /** 记下 agent 声明的会话模式;两种写法都留着(权限和计划可能各在一边)。 */
  private applyModes(setup: SessionSetup | null | undefined): void {
    this.setModes({
      configOptions: setup?.configOptions ?? this.modeSetup.configOptions ?? null,
      modes: setup?.modes ?? this.modeSetup.modes ?? null,
    });
  }

  private setModes(setup: ModeSetup): void {
    this.modeSetup = setup;
    this.axes = modeAxesOf(setup);
    const { plan, planId } = this.axes;
    if (plan !== null && plan.current !== null && plan.current !== planId)
      this.planOff = plan.current;
  }

  /**
   * agent 自己切了模式(`current_mode_update`、`config_option_update`):进出计划和线程想要的不一样时告诉上层。
   * 退出计划后 agent 所在的权限档能对应上线程的权限模式,就一并带上,免得下一回合又被切回去。
   */
  private syncPlan(): void {
    const active = this.planActive();
    if (active === this.planWanted) return;
    this.planWanted = active;
    const current = this.axes.mode?.current;
    const runtimeMode =
      !active && this.planShared() && this.runtimeMode !== null && typeof current === "string"
        ? runtimeModeOfNative(current, this.axes.mode?.ids)
        : undefined;
    if (runtimeMode !== undefined) this.runtimeMode = runtimeMode;
    this.emit({
      type: "mode.changed",
      planMode: active,
      ...(runtimeMode === undefined ? {} : { runtimeMode }),
    });
  }

  modelState(): SessionModelState {
    return {
      modelId: this.currentModel,
      context:
        this.contextWindows.length === 0
          ? null
          : { current: this.contextCurrent, available: this.contextWindows },
      thinking:
        this.thoughtConfigId === undefined
          ? null
          : { current: this.thoughtCurrent, available: this.thoughtLevels },
      ...(this.commandsKnown
        ? { ultracode: ultracodeSupported(this.slashCommands, this.thoughtLevels) }
        : {}),
      ...(this.speedConfigId === undefined
        ? {}
        : { speed: { current: this.speedCurrent, available: this.speedLevels } }),
    };
  }

  private applyThought(setup: SessionSetup | null | undefined): void {
    const context = contextOptionOf(setup);
    // grok 没有 context 配置项,档位在当前模型的 `_meta.contextWindows` 里(2.0.25 实测),
    // 设置走 set_model 的 `_meta.contextWindow`(见 setContextWindow)
    const meta = context === undefined ? grokCurrentModelMeta(setup) : null;
    this.contextWindows =
      context !== undefined ? contextWindowsOf(context) : (meta?.contextWindows ?? []);
    this.contextCurrent =
      context !== undefined
        ? contextCurrentOf(context)
        : (meta?.contextWindow ?? meta?.totalContextTokens ?? null);
    this.contextConfigId = context?.id;
    this.contextViaModel = context === undefined && (meta?.contextWindows?.length ?? 0) > 0;
    this.contextChoices =
      context !== undefined
        ? flattenChoices(context).flatMap((choice) => {
            const tokens = parseTokenCount(choice.value) ?? parseTokenCount(choice.name);
            return tokens === null ? [] : [{ value: choice.value, tokens }];
          })
        : (meta?.contextWindows ?? []).map((tokens) => ({ value: String(tokens), tokens }));
    const speed = speedOptionOf(setup);
    this.speedConfigId = speed?.id;
    this.speedLevels = speed === undefined ? [] : thinkingLevelsOf(speed);
    this.speedCurrent =
      speed !== undefined && typeof speed.currentValue === "string" ? speed.currentValue : null;
    const option = thoughtOptionOf(setup);
    if (option === undefined) return this.dropThought(false);
    this.thoughtConfigId = option.id;
    this.thoughtLevels = thinkingLevelsOf(option);
    this.thoughtCurrent = typeof option.currentValue === "string" ? option.currentValue : null;
  }

  private dropThought(dropContext = true): void {
    if (dropContext) {
      this.contextWindows = [];
      this.contextCurrent = null;
      this.contextConfigId = undefined;
      this.contextChoices = [];
      this.speedConfigId = undefined;
      this.speedLevels = [];
      this.speedCurrent = null;
    }
    this.thoughtConfigId = undefined;
    this.thoughtLevels = [];
    this.thoughtCurrent = null;
  }

  respondToRequest(input: {
    nativeKey: string;
    optionId: string;
    answers?: ReadonlyArray<AnswerInfo>;
  }): void {
    const pending = this.permissions.get(input.nativeKey);
    if (pending === undefined) throw new Error("No such pending request.");
    this.permissions.delete(input.nativeKey);
    pending.respond(input.optionId, input.answers);
  }

  async close(): Promise<void> {
    this.finishTurn("interrupted", null);
    await this.discard?.();
    this.connection.close();
    await Promise.race([this.exited, new Promise((resolve) => setTimeout(resolve, 3000).unref())]);
  }

  private emit(event: AdapterEvent): void {
    this.eventListener(event);
  }

  private fireClosed(): void {
    if (this.closedFired) return;
    this.closedFired = true;
    for (const listener of this.closedListeners.splice(0)) listener();
  }

  private notePromptOutcome(outcome: PromptOutcome): void {
    const current = this.promptOutcome;
    if (
      current === null ||
      PROMPT_OUTCOME_RANK[outcome.status] >= PROMPT_OUTCOME_RANK[current.status]
    )
      this.promptOutcome = outcome;
  }

  private finishIfPromptsSettled(runId: string): void {
    if (this.runId !== runId || this.mainPromptPending || this.pendingPromptSteers.size > 0) return;
    const outcome: PromptOutcome = this.promptOutcome ?? { status: "completed", error: null };
    this.finishTurn(outcome.status, outcome.error, outcome.limit);
  }

  /** 每条到达终态的路径都走这里:先把未回答的权限请求用 cancelled 回掉,再发 turn.terminal。 */
  private finishTurn(
    status: "completed" | "interrupted" | "failed",
    error: string | null,
    limit?: "output" | "requests",
  ): void {
    if (this.autoIdleTimer !== null) {
      clearTimeout(this.autoIdleTimer);
      this.autoIdleTimer = null;
    }
    const runId = this.runId;
    if (runId === null || this.stoppingGoal) return;
    if (this.goalStop !== undefined) {
      const action = this.stopRequested ? goalStopAction(this.goalStop, this.goal) : null;
      if (action !== null) {
        void this.stopGoal(runId, action).then(() => this.finishTurn(status, error, limit));
        return;
      }
      if (status === "completed" && !this.stopRequested && limit === undefined)
        this.goal = goalOnCompleted(this.goalStop, this.goal);
    }
    // 没有输出的回合:报过两个游标才知道第一个是 prompt 之前的(另一个是对话末尾的)
    if (this.anchorCandidates.length >= 2) this.settleAnchor(runId);
    // 重试没等到结束通知回合就结束了:按回合的结局收尾
    this.endRetry(
      runId,
      this.stopRequested || status === "interrupted"
        ? "cancelled"
        : status === "failed"
          ? "failed"
          : "succeeded",
    );
    // vibe 的压缩卡没等到完成更新回合就结束了:一样按回合的结局收尾(检查点卡在 wire 上可能一直不完成)
    for (const key of this.vibeOpenCompactions) {
      this.emit({
        type: "compaction.updated",
        runId,
        nativeKey: key,
        status:
          this.stopRequested || status === "interrupted"
            ? "cancelled"
            : status === "failed"
              ? "failed"
              : "completed",
        trigger: this.compactRun ? "manual" : "auto",
      });
    }
    this.vibeOpenCompactions.clear();
    this.reportDroidUsage(runId);
    this.runId = null;
    this.mainPromptPending = false;
    this.pendingPromptSteers.clear();
    this.promptOutcome = null;
    if (this.autonomous.auto) this.autonomous = autonomousOnAutoEnd(this.autonomous);
    this.cancelPermissions();
    this.emit({
      type: "turn.terminal",
      runId,
      status: status === "failed" && this.stopRequested ? "interrupted" : status,
      error: status === "failed" && this.stopRequested ? null : error,
      ...(limit === undefined ? {} : { limit }),
    });
  }

  /** `before`:这次之前的目标;换了一个并且在追,就是用户刚设下或接回的。 */
  private announceGoal(runId: string, before: Goal | null): void {
    const objective = this.goal?.live === true ? this.goal.objective : null;
    const started = objective !== null && this.goal !== before;
    this.emit({
      type: "goal.updated",
      runId,
      objective,
      ...(started ? { started: true as const } : {}),
    });
  }

  private async stopGoal(runId: string, action: "pause" | "clear"): Promise<void> {
    const objective = this.goal?.objective ?? "";
    this.goal = null;
    this.stoppingGoal = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ok = true;
    try {
      await Promise.race([
        this.connection.request("_session/goal", { sessionId: this.sessionId, action }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), GOAL_STOP_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      ok = false;
      console.warn("could not stop the agent's goal", error);
    } finally {
      clearTimeout(timer);
      this.stoppingGoal = false;
    }
    this.emit({ type: "goal.stopped", runId, action, objective, ok });
  }

  /** 收尾正在进行的那轮重试;没有就什么都不做。`attempt` / `error` 不给就用这轮记下的。 */
  private endRetry(
    runId: string,
    status: "succeeded" | "failed" | "cancelled",
    attempt?: number,
    error?: string,
  ): void {
    const retry = this.retry;
    if (retry === null) return;
    this.retry = null;
    this.emit({
      type: "retry.updated",
      runId,
      nativeKey: retry.key,
      status,
      attempt: attempt ?? retry.attempt ?? retry.maxAttempts ?? 1,
      ...(retry.maxAttempts === undefined ? {} : { maxAttempts: retry.maxAttempts }),
      error: error ?? retry.error,
    });
  }

  /**
   * opencode 的重试(`parseOpencodeRetry`):安排一次就是这一轮的一次等待;null 是重试开始发请求了,
   * 之后有了模型输出就算成功,再失败它会安排下一次(还是这一轮)。只记回合里的。
   */
  private onOpencodeRetry(retry: OpencodeRetry | null): void {
    const runId = this.runId;
    if (runId === null) return;
    if (retry === null) {
      if (this.retry !== null) this.retry.implicit = true;
      return;
    }
    this.lastChunk = "t";
    this.retry ??= { key: `retry:${++this.retries}`, error: retry.error };
    delete this.retry.implicit;
    this.retry.attempt = retry.attempt;
    this.retry.error = retry.error;
    this.emit({
      type: "retry.updated",
      runId,
      nativeKey: this.retry.key,
      status: "waiting",
      attempt: retry.attempt,
      ...(retry.delayMs === undefined ? {} : { delayMs: retry.delayMs }),
      error: retry.error,
    });
  }

  /**
   * fx 的模型请求恢复(`parseFxRecovery`):waiting 是一次重试前的倒计时,retrying 是请求已经发出
   * (和 opencode 的 null 一样标记 implicit,等模型输出算成功)。没有结束通知、没有最大次数,
   * 第几次重试 agent 自己报。只记回合里的。
   */
  private onFxRecovery(recovery: FxRecovery): void {
    const runId = this.runId;
    if (runId === null) return;
    this.lastChunk = "t";
    if (recovery.state === "retrying") {
      if (this.retry !== null) this.retry.implicit = true;
      return;
    }
    this.retry ??= { key: `retry:${++this.retries}`, error: recovery.cause };
    delete this.retry.implicit;
    this.retry.attempt = recovery.attempt;
    this.retry.error = recovery.cause;
    this.emit({
      type: "retry.updated",
      runId,
      nativeKey: this.retry.key,
      status: "waiting",
      attempt: recovery.attempt,
      ...(recovery.delayMs === undefined ? {} : { delayMs: recovery.delayMs }),
      error: recovery.cause,
    });
  }

  /**
   * Codex 报的错误(`acpCodexError.ts`),只记回合里的:带次数的重连记成一轮重试(没有等待时长,也没有结束通知),
   * 别的(没有次数的重连、别的回合的错误)作为回合内的一行提示,同一句只提示一次。
   */
  private onCodexError(error: CodexError): void {
    const runId = this.runId;
    if (runId === null) return;
    this.lastChunk = "t";
    if (!error.willRetry || error.attempt === undefined || error.maxAttempts === undefined) {
      if (this.codexNotices.has(error.text)) return;
      this.codexNotices.add(error.text);
      this.emit({ type: "notice.added", runId, text: error.text });
      return;
    }
    if (this.retry === null)
      this.retry = {
        key: `retry:${++this.retries}`,
        maxAttempts: error.maxAttempts,
        error: error.text,
        implicit: true,
      };
    this.retry.attempt = error.attempt;
    this.retry.maxAttempts = error.maxAttempts;
    this.retry.error = error.text;
    this.emit({
      type: "retry.updated",
      runId,
      nativeKey: this.retry.key,
      status: "waiting",
      attempt: error.attempt,
      maxAttempts: error.maxAttempts,
      error: error.text,
    });
  }

  /**
   * vibe-acp 的重试(`_session/retrying`，见 acpExtNotifications.ts 的 parseVibeRetrying):只有开始、
   * 没有结束通知，agent 也不报次数——和 Codex 一样 implicit 等模型输出推断成功，尝试次数本地数，
   * 不封顶(不写"第 N/M 次"，和 opencode 一样)。只记回合里的。
   */
  private onVibeRetrying(retrying: VibeRetrying): void {
    const runId = this.runId;
    if (runId === null) return;
    this.lastChunk = "t";
    const error = retrying.detail !== "" ? retrying.detail : retrying.category;
    this.retry ??= { key: `retry:${++this.retries}`, error };
    this.retry.error = error;
    this.retry.implicit = true;
    this.retry.attempt = (this.retry.attempt ?? 0) + 1;
    this.emit({
      type: "retry.updated",
      runId,
      nativeKey: this.retry.key,
      status: "waiting",
      attempt: this.retry.attempt,
      error,
    });
  }

  private cancelPermissions(): void {
    for (const [key, pending] of this.permissions) {
      if (pending.background === true) continue;
      this.permissions.delete(key);
      try {
        pending.cancel();
      } catch {
        // 连接已断开
      }
    }
  }

  /**
   * 扩展通知报的自动重试和自动压缩(omp)。只记回合里的;重试没有 end 又来 start 是同一轮的下一次,
   * 和 pi 的 `auto_retry_*` 同一套语义。
   */
  private handleExtProgress(progress: ExtProgress): void {
    const runId = this.runId;
    if (runId === null) return;
    this.lastChunk = "t";
    switch (progress.kind) {
      case "retry.start": {
        this.retry ??= {
          key: `retry:${++this.retries}`,
          maxAttempts: progress.attempt,
          error: progress.error,
        };
        this.retry.error = progress.error;
        const maxAttempts = progress.maxAttempts ?? this.retry.maxAttempts ?? progress.attempt;
        this.retry.maxAttempts = maxAttempts;
        this.emit({
          type: "retry.updated",
          runId,
          nativeKey: this.retry.key,
          status: "waiting",
          attempt: progress.attempt,
          maxAttempts,
          ...(progress.delayMs === undefined ? {} : { delayMs: progress.delayMs }),
          error: progress.error,
        });
        return;
      }
      case "retry.end":
        this.endRetry(
          runId,
          progress.success ? "succeeded" : this.stopRequested ? "cancelled" : "failed",
          progress.attempt,
          progress.success || this.stopRequested ? undefined : progress.finalError,
        );
        return;
      case "compaction.start": {
        this.extCompaction = `c:ext:${++this.extCompactions}`;
        this.emit({
          type: "compaction.updated",
          runId,
          nativeKey: this.extCompaction,
          status: "running",
          trigger: this.compactRun ? "manual" : "auto",
        });
        return;
      }
      case "compaction.end": {
        const nativeKey = this.extCompaction ?? `c:ext:${++this.extCompactions}`;
        this.extCompaction = null;
        this.emit({
          type: "compaction.updated",
          runId,
          nativeKey,
          status: progress.status,
          trigger: this.compactRun ? "manual" : "auto",
          ...(progress.tokensBefore === undefined ? {} : { tokensBefore: progress.tokensBefore }),
          ...(progress.error === undefined ? {} : { error: progress.error }),
        });
        return;
      }
    }
  }

  private handleUpdate(update: SessionUpdate): void {
    // 会话级的状态:不管有没有回合都要记
    switch (update.sessionUpdate) {
      case "usage_update": {
        const used = finiteNumber(update.used);
        if (used === undefined) return;
        const size = finiteNumber(update.size);
        const amount = finiteNumber(update.cost?.amount);
        const currency = update.cost?.currency;
        this.lastUsage = {
          type: "context.updated",
          used,
          size: size === undefined || size === 0 ? null : size,
          ...(amount !== undefined && typeof currency === "string" && currency !== ""
            ? { cost: { amount, currency } }
            : {}),
          ...(this.lastCache === undefined ? {} : { cache: this.lastCache }),
        };
        this.emit(this.lastUsage);
        return;
      }
      case "session_info_update": {
        const busy = agentBusyOf(update);
        if (busy !== null) this.onAgentBusy(busy);
        const codexError = parseCodexError(update._meta);
        if (codexError !== null) this.onCodexError(codexError);
        const opencodeRetry = parseOpencodeRetry(update._meta, Date.now());
        if (opencodeRetry !== undefined) this.onOpencodeRetry(opencodeRetry);
        const fxRecovery = parseFxRecovery(update._meta);
        if (fxRecovery !== null) this.onFxRecovery(fxRecovery);
        if (this.kiroContext) {
          const percent = parseKiroContextPercent(update._meta);
          if (percent !== null) this.emit({ type: "context.percent", percent });
          const breakdown = parseKiroContextBreakdown(update._meta);
          if (breakdown !== null) this.kiroContextCache = breakdown;
        }
        if (this.kiroCredits && this.runId !== null) {
          // 回合末的计量比 session/prompt 的响应先到(实测),这时 runId 还是这个回合的
          const credits = parseKiroTurnCredits(update._meta);
          if (credits !== null) this.emit({ type: "turn.credits", runId: this.runId, credits });
        }
        if (typeof update.title === "string" && update.title.trim() !== "")
          this.emit({ type: "title.updated", text: update.title.trim() });
        return;
      }
      case "prompt_suggestions_update": {
        if (this.probe !== null) return;
        this.emit({ type: "promptSuggestion.updated", text: promptSuggestionOf(update) });
        return;
      }
      case "available_commands_update": {
        const commands = acpSlashCommands(update.availableCommands);
        const command = commands.find((entry) => entry.name === COMPACT_COMMAND);
        this.compactCommand =
          command === undefined
            ? null
            : {
                input: command.input !== undefined,
                ...(command.input?.hint === undefined ? {} : { hint: command.input.hint }),
              };
        this.slashCommands = commands;
        this.commandsKnown = true;
        this.emit({ type: "commands.updated", commands });
        for (const listener of this.commandsListeners.splice(0)) listener();
        return;
      }
      case "current_mode_update": {
        if (typeof update.currentModeId !== "string" || update.currentModeId === "") return;
        this.setModes(withCurrentMode(this.modeSetup, update.currentModeId));
        this.syncPlan();
        return;
      }
      case "config_option_update": {
        if (!Array.isArray(update.configOptions)) return;
        this.setModes({ ...this.modeSetup, configOptions: update.configOptions });
        this.observeConfig({ configOptions: update.configOptions });
        this.syncPlan();
        return;
      }
    }
    // 停目标时 agent 回的一句英文说明由 `goal.stopped` 代替
    if (this.stoppingGoal) return;
    // 子 agent 自己的文字和思考(Claude 的流式块带 `_meta.claudeCode.parentToolUseId`):它的结论会作为派出它的
    // 工具调用的输出回来,不混进主回复(Claude Code 自己的界面也不显示)
    if (
      (update.sessionUpdate === "agent_message_chunk" ||
        update.sessionUpdate === "agent_thought_chunk") &&
      subagentInfo(update._meta)?.parentId !== undefined
    )
      return;
    // 提示:回合里的是回合内的一行提示;第一个回合之前的(MCP 没起来)收进开场白,之后回合外的丢掉。
    // 它不是模型的输出,可能比这条 prompt 的游标先到(接回后第一个回合的 MCP 提示),不定锚点
    if (update.sessionUpdate === "notice") {
      const text = noticeTextOf(update);
      if (text === null) return;
      if (this.runId !== null) {
        this.lastChunk = "t";
        this.emit({ type: "notice.added", runId: this.runId, text });
      } else if (
        this.preamble !== null &&
        this.probe === null &&
        !this.replaying &&
        this.quietPrompts === 0
      ) {
        this.preamble.push(text);
        this.preambleMessage = undefined;
      }
      return;
    }
    if (this.runId === null && this.startsQuietTurn(update)) this.beginQuietTurn();
    const runId = this.runId;
    if (runId === null) {
      if (
        update.sessionUpdate !== "agent_message_chunk" ||
        update.content?.type !== "text" ||
        typeof update.content.text !== "string"
      )
        return;
      if (this.probe !== null) this.probe.text += update.content.text;
      else if (this.preamble !== null && !this.replaying && this.quietPrompts === 0) {
        const messageId = typeof update.messageId === "string" ? update.messageId : undefined;
        const last = this.preamble.length - 1;
        if (messageId !== undefined && messageId === this.preambleMessage && last >= 0)
          this.preamble[last] += update.content.text;
        else this.preamble.push(update.content.text);
        this.preambleMessage = messageId;
      }
      return;
    }
    if (this.quietAuto) this.armQuietEnd();
    if (typeof update.messageId === "string") this.turnMessages.add(update.messageId);
    if (update.sessionUpdate === "cursor_update") {
      const capabilities = isRecordValue(update.capabilities) ? update.capabilities : null;
      if (
        this.anchorSettled ||
        typeof update.cursorId !== "string" ||
        update.cursorId === "" ||
        capabilities === null ||
        (capabilities["fork"] == null && capabilities["rewind"] == null)
      )
        return;
      this.anchorCandidates.push(update.cursorId);
      // 能原地截断的游标只会在 prompt 之前(对话末尾的那个不能),不用等输出
      if (capabilities["rewind"] != null) this.settleAnchor(runId);
      return;
    }
    this.settleAnchor(runId);
    // Codex 的重试没有结束通知:又有了模型的输出就是成功了(codex-acp 自己写的错误正文没有 messageId,不算)
    if (
      this.retry?.implicit === true &&
      !(update.sessionUpdate === "agent_message_chunk" && typeof update.messageId !== "string")
    )
      this.endRetry(runId, "succeeded");
    switch (update.sessionUpdate) {
      case "compaction_update":
      case "compaction_summary_chunk": {
        const id = update.compactionId;
        if (typeof id !== "string" || id === "") return;
        const known = this.compactions.get(id) ?? { summary: "", status: "in_progress" };
        if (update.sessionUpdate === "compaction_summary_chunk") {
          const chunk = update.content;
          if (chunk?.type === "text" && typeof chunk.text === "string") known.summary += chunk.text;
        } else {
          if (typeof update.status === "string") known.status = update.status;
          // patch 语义:没给不动,null 或 [] 清空,给了就整份替换
          if (update.summary === null) known.summary = "";
          else if (update.summary !== undefined) known.summary = textOf(update.summary);
        }
        this.compactions.set(id, known);
        this.lastChunk = "t";
        const status =
          known.status === "completed"
            ? "completed"
            : known.status === "failed"
              ? "failed"
              : known.status === "cancelled"
                ? "cancelled"
                : "running";
        this.emit({
          type: "compaction.updated",
          runId,
          nativeKey: `c:${id}`,
          status,
          trigger: this.compactRun ? "manual" : "auto",
          ...(known.summary === "" ? {} : { summary: known.summary }),
          ...(typeof update.error === "string" && update.error !== ""
            ? { error: update.error }
            : {}),
        });
        return;
      }
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        // agent 回传的图片:单独一条,前后的文字各自成段
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          update.content?.type === "image" &&
          typeof update.content.data === "string" &&
          typeof update.content.mimeType === "string"
        ) {
          this.segment += 1;
          this.lastChunk = "i";
          this.emit({
            type: "item.image",
            runId,
            nativeKey: `i:${this.segment}`,
            mimeType: update.content.mimeType,
            data: update.content.data,
          });
          return;
        }
        if (update.content?.type !== "text" || typeof update.content.text !== "string") return;
        const kind = update.sessionUpdate === "agent_message_chunk" ? "a" : "r";
        // 手动压缩没有结构化进展的(omp):认它回的那句话。成功的那句只是重复卡片上的数,不另写一条回复
        if (
          kind === "a" &&
          this.compactRun &&
          this.compactions.size === 0 &&
          this.extCompactions === 0
        ) {
          const reply = parseCompactReply(update.content.text);
          if (reply !== null) {
            this.emit({
              type: "compaction.updated",
              runId,
              nativeKey: "c:reply",
              status: reply.status,
              trigger: "manual",
              ...(reply.tokensBefore === undefined ? {} : { tokensBefore: reply.tokensBefore }),
              ...(reply.tokensAfter === undefined ? {} : { tokensAfter: reply.tokensAfter }),
              ...(reply.error === undefined ? {} : { error: reply.error }),
            });
            if (reply.status === "completed") return;
          }
        }
        if (this.lastChunk !== kind) this.segment += 1;
        this.lastChunk = kind;
        this.emit({
          type: "item.delta",
          runId,
          nativeKey: `${kind}:${this.segment}`,
          itemType: kind === "a" ? "assistant_message" : "reasoning",
          text: update.content.text,
        });
        return;
      }
      case "tool_call":
      case "tool_call_update":
        this.handleTool(runId, update);
        return;
      case "subagent_update":
        this.handleSubagent(runId, this.sessionId, update);
        return;
      case "plan": {
        // 待办清单一个回合一份,后来的整份替换前面的
        this.lastChunk = "t";
        this.emit({
          type: "plan.updated",
          runId,
          nativeKey: "plan",
          entries: parsePlanEntries(update.entries),
        });
        return;
      }
      case "plan_update": {
        const plan = isRecordValue(update.plan) ? update.plan : null;
        if (plan === null) return;
        this.lastChunk = "t";
        if (plan["type"] === "items") {
          this.plans.add(String(plan["planId"]));
          this.emit({
            type: "plan.updated",
            runId,
            nativeKey: "plan",
            entries: parsePlanEntries(plan["entries"]),
          });
        } else if (
          plan["type"] === "markdown" &&
          typeof plan["planId"] === "string" &&
          typeof plan["content"] === "string" &&
          plan["content"] !== ""
        )
          // 计划模式写的计划:作为一段回复显示,每次是完整的当前内容
          this.emit({
            type: "item.updated",
            runId,
            nativeKey: `pm:${plan["planId"]}`,
            item: {
              type: "assistant_message",
              status: "running",
              text: plan["content"],
              tool: null,
            },
          });
        return;
      }
      case "plan_removed": {
        if (!this.plans.has(String(update.planId))) return;
        this.lastChunk = "t";
        this.emit({ type: "plan.updated", runId, nativeKey: "plan", entries: [] });
        return;
      }
      default:
        console.debug(`ignored session update: ${update.sessionUpdate ?? "(none)"}`);
    }
  }

  /**
   * 一个工具调用的新状态(ACP 的更新只替换给出的字段)。`parentId` 给了就是子 agent 会话里的调用,挂在那个子 agent
   * 的卡片下面;否则从 Claude 的 `_meta` 认出子 agent 关系。
   */
  /**
   * vibe 的压缩卡合成一条压缩条目(vibeCompaction 打开才认,见 `AcpAdapterOptions.vibeCompaction`)。
   * 两张卡:检查点卡(`_meta.checkpoint_kind` 是 `"compaction"`,rawInput 带 `trigger`/`currentContextTokens`,
   * 自动压缩只有它)和手动 `/compact` 的摘要卡(标题固定 "Compacting conversation history...",完成更新的
   * content 里是摘要正文)。卡片本身都不出:检查点卡在 wire 上可能一直不完成,出了会转圈。
   * 返回 true 表示这条更新被接走了。只认主会话的卡(子 agent 的不算)。
   */
  private handleVibeCompaction(runId: string, id: string, update: SessionUpdate): boolean {
    if (!this.vibeCompaction) return false;
    const role = this.vibeCompactionCards.get(id);
    if (update.sessionUpdate === "tool_call") {
      const meta = isRecordValue(update._meta) ? update._meta : null;
      if (meta?.["checkpoint_kind"] === "compaction") {
        this.vibeCompactionCards.set(id, "checkpoint");
        const key = `c:vibe:${id}`;
        this.vibeCheckpointKey = key;
        this.vibeOpenCompactions.add(key);
        const raw = isRecordValue(update.rawInput) ? update.rawInput : null;
        const wire = raw?.["trigger"];
        const tokensBefore = raw?.["currentContextTokens"];
        this.emit({
          type: "compaction.updated",
          runId,
          nativeKey: key,
          status: "running",
          trigger:
            wire === "automatic"
              ? "auto"
              : wire === "manual"
                ? "manual"
                : this.compactRun
                  ? "manual"
                  : "auto",
          ...(typeof tokensBefore === "number" ? { tokensBefore } : {}),
        });
        return true;
      }
      // 摘要卡没有 _meta,只能认标题(vibe 源码里的固定文案)
      if (update.title === "Compacting conversation history...") {
        this.vibeCompactionCards.set(id, "summary");
        return true;
      }
      return false;
    }
    if (role === undefined) return false;
    // 卡片的更新:按 id 认,不看 _meta(更新可能不带)
    const status = toolStatus(update.status);
    if (status === undefined || status === "running") return true;
    if (role === "checkpoint") {
      const key = `c:vibe:${id}`;
      this.vibeOpenCompactions.delete(key);
      const error = status === "failed" ? vibeCardError(update) : undefined;
      this.emit({
        type: "compaction.updated",
        runId,
        nativeKey: key,
        status,
        trigger: this.compactRun ? "manual" : "auto",
        ...(error === undefined ? {} : { error }),
      });
      return true;
    }
    // 摘要卡:完成更新的 content 里是摘要正文;nativeKey 认最近的检查点卡,两张卡合成一条
    const key = this.vibeCheckpointKey ?? `c:vibe:summary:${id}`;
    this.vibeOpenCompactions.delete(key);
    const summary = vibeCardText((update as { readonly content?: unknown }).content);
    const error = status === "failed" ? vibeCardError(update) : undefined;
    this.emit({
      type: "compaction.updated",
      runId,
      nativeKey: key,
      status,
      // 摘要卡只在 `/compact` 命令里发,一定是 manual；成对时 trigger 以先到的检查点卡为准(ingestor 首次写入赢)
      trigger: "manual",
      ...(status === "completed" && summary !== undefined ? { summary } : {}),
      ...(error === undefined ? {} : { error }),
    });
    return true;
  }

  private handleTool(runId: string, update: SessionUpdate, parentId?: string): void {
    const id = update.toolCallId;
    if (id === undefined) return;
    this.lastChunk = "t";
    if (parentId === undefined && this.handleVibeCompaction(runId, id, update)) return;
    const known = this.tools.get(id);
    // 工具调用的 content 是数组(文字块、diff),和消息块的 content 不同
    const content: unknown = (update as { readonly content?: unknown }).content;
    const location =
      singleLocation((update as { readonly locations?: unknown }).locations, this.cwd) ??
      known?.location;
    const next: ToolState = {
      title:
        typeof update.title === "string"
          ? acpToolTitle(update.title, location, this.cwd)
          : (known?.title ?? "Tool call"),
      kind: update.kind ?? known?.kind ?? "other",
      status: toolStatus(update.status) ?? known?.status ?? "running",
      rawInput: update.rawInput ?? known?.rawInput,
      content: Array.isArray(content) ? content : known?.content,
      rawOutput: update.rawOutput ?? known?.rawOutput,
    };
    const stream = mergeToolStream(known?.stream, update._meta);
    if (stream !== undefined) next.stream = stream;
    if (known?.images !== undefined) next.images = known.images;
    if (known?.imageFilePaths !== undefined) next.imageFilePaths = known.imageFilePaths;
    if (location !== undefined) next.location = location;
    if (known?.before !== undefined) next.before = known.before;
    else if (next.kind === "edit" && location !== undefined) next.before = readBeforeEdit(location);
    if (
      known?.mcp === true ||
      (isRecordValue(update._meta) && update._meta["is_mcp_tool_call"] === true)
    )
      next.mcp = true;
    const name = typeof update.name === "string" ? update.name : known?.name;
    if (name !== undefined) next.name = name;
    const sub = subagentInfo(update._meta);
    const launch = subagentLaunch(next);
    if (launch?.childSession !== undefined) this.childLaunchers.set(launch.childSession, id);
    // opencode 的标题就是工具名 `subagent`:换成子任务标题；Droid 没有 name 字段,标题 "Task" 就是工具名
    if (launch?.description !== undefined && (next.title === name || name === undefined))
      next.title = launch.description;
    const subagent = launch !== null ? true : sub === null ? known?.subagent : sub.subagent;
    const parent =
      parentId ?? sub?.parentId ?? this.launcherOf(sub?.childSession) ?? known?.parentId;
    if (subagent !== undefined) next.subagent = subagent;
    if (parent !== undefined) next.parentId = parent;
    // 挂到子 agent 下面了,agent 加在工具标题前面的子任务标题就是重复
    const prefix = sub?.childSession?.title;
    if (parent !== undefined && prefix !== undefined && next.title.startsWith(`${prefix}: `))
      next.title = next.title.slice(prefix.length + 2);
    this.tools.set(id, next);
    // Antigravity 的待办清单是工具 `update_steps`:画成待办清单,不出工具卡片(子 agent 的不算)
    const steps = parent === undefined ? stepsPlanOf(next.name, next.rawInput) : undefined;
    if (steps !== undefined) {
      this.emit({ type: "plan.updated", runId, nativeKey: "plan", entries: steps });
      return;
    }
    const detail = acpToolDetail(next);
    const proposedPlan =
      next.kind === "switch_mode" ? proposedPlanOf(next) : feedbackArtifactOf(next);
    this.emit({
      type: "item.updated",
      runId,
      nativeKey: `t:${id}`,
      item: {
        type: "tool_call",
        status: next.status,
        text: next.title,
        tool: {
          kind: next.kind,
          nativeId: id,
          ...(next.subagent === undefined ? {} : { subagent: next.subagent }),
          ...(next.parentId === undefined ? {} : { parentId: next.parentId }),
        },
        ...(detail === undefined ? {} : { detail }),
        ...(proposedPlan === undefined ? {} : { proposedPlan }),
      },
    });
    this.emitToolImages(runId, id, next);
    this.emitToolImageFiles(runId, id, next);
  }

  /**
   * 子会话(opencode)里的调用挂在哪个工具调用下面:派出它的 `subagent` 调用返回时报了子会话 id 就用它;
   * 还没返回(前台跑的子 agent)就按子任务标题找本回合还没对上子会话的那个。都对不上就不挂。
   */
  private launcherOf(
    child: { readonly id: string; readonly title?: string } | undefined,
  ): string | undefined {
    if (child === undefined) return undefined;
    const known = this.childLaunchers.get(child.id);
    if (known !== undefined || child.title === undefined) return known;
    const claimed = new Set(this.childLaunchers.values());
    for (const [toolId, tool] of this.tools) {
      if (claimed.has(toolId) || subagentLaunch(tool)?.description !== child.title) continue;
      this.childLaunchers.set(child.id, toolId);
      return toolId;
    }
    return undefined;
  }

  /**
   * 子 agent 会话里的更新(ACP 的 subagents 草案,codex-acp 在声明了 `subagents` 后发):通知的 `sessionId` 是子会话。
   * 只认回合里的工具调用(挂在子 agent 卡片下面)和孙辈的 `subagent_update`;子 agent 自己的文字、计划等不进主回复
   * (它的结论会回到派出它的会话里),和 Claude 的子 agent 一样。
   */
  private handleChildUpdate(childSessionId: string, update: SessionUpdate): void {
    const runId = this.runId;
    if (runId === null) return;
    switch (update.sessionUpdate) {
      case "tool_call":
      case "tool_call_update":
        this.handleTool(runId, update, this.subagentCard(runId, childSessionId));
        return;
      case "subagent_update":
        this.handleSubagent(runId, childSessionId, update);
        return;
    }
  }

  /**
   * 子 agent 的卡片:一条 `subagent` 的工具调用(`t:sa:<子会话>`),标题是 agent 给的名字或描述,状态跟着
   * `state` 走(idle 完成、出错失败、其余在跑)。孙辈的卡片挂在它父辈的卡片下面。
   */
  private handleSubagent(runId: string, parentSessionId: string, update: SessionUpdate): void {
    const child = typeof update.sessionId === "string" ? update.sessionId : "";
    if (child === "" || child === this.sessionId) return;
    const known = this.subagents.get(child);
    const state = isRecordValue(update.state) ? update.state : null;
    // `stopReason` 是字符串;失败是 `idle` + `stopReason: "error"`(原因在 `state.error`),取消是 `"cancelled"`
    const stop = state?.["stopReason"];
    const status: ToolStatus =
      state === null
        ? (known?.status ?? "running")
        : state["state"] === "idle"
          ? stop === "error" || stop === "cancelled" || state["error"] != null
            ? "failed"
            : "completed"
          : state["state"] === "unknown"
            ? (known?.status ?? "running")
            : "running";
    const title =
      typeof update.title === "string" && update.title.trim() !== ""
        ? update.title.trim()
        : undefined;
    const description =
      typeof update.description === "string" && update.description.trim() !== ""
        ? update.description.trim()
        : undefined;
    // 子会话报自己的状态时不改它挂在谁下面
    const parentCard =
      parentSessionId === this.sessionId || parentSessionId === child
        ? undefined
        : this.subagentCard(runId, parentSessionId);
    const about = description ?? known?.description;
    const parentId = parentCard ?? known?.parentId;
    const next: SubagentCard = {
      title: title ?? known?.title ?? about ?? "Agent",
      status,
      runId: null,
      ...(about === undefined ? {} : { description: about }),
      ...(parentId === undefined ? {} : { parentId }),
    };
    this.subagents.set(child, next);
    this.emitSubagentCard(runId, child, next);
  }

  /** 这个子会话的卡片在本回合里的 nativeId(本回合还没发过就先发一次;没见过的子会话按未命名的子 agent 记)。 */
  private subagentCard(runId: string, childSessionId: string): string {
    const known = this.subagents.get(childSessionId);
    if (known === undefined) {
      const card: SubagentCard = { title: "Agent", status: "running", runId: null };
      this.subagents.set(childSessionId, card);
      this.emitSubagentCard(runId, childSessionId, card);
    } else if (known.runId !== runId) this.emitSubagentCard(runId, childSessionId, known);
    return `sa:${childSessionId}`;
  }

  private emitSubagentCard(runId: string, childSessionId: string, card: SubagentCard): void {
    card.runId = runId;
    this.lastChunk = "t";
    this.emit({
      type: "item.updated",
      runId,
      nativeKey: `t:sa:${childSessionId}`,
      item: {
        type: "tool_call",
        status: card.status,
        text: card.title,
        tool: {
          kind: "think",
          nativeId: `sa:${childSessionId}`,
          subagent: true,
          ...(card.parentId === undefined ? {} : { parentId: card.parentId }),
        },
        ...(card.description === undefined || card.description === card.title
          ? {}
          : { detail: { input: card.description, outputs: [] } }),
      },
    });
  }

  /**
   * 工具调用带回的图片(Codex 的图片生成)作为单独一条 `item.image` 发出去,每张只发一次。读文件(kind `read`)
   * 和 MCP 工具(codex-acp 标了 `is_mcp_tool_call`、Claude 的 `mcp__` 开头)回的图片是给模型看的,不往时间线里放。
   */
  private emitToolImages(runId: string, id: string, tool: ToolState): void {
    if (tool.kind === "read" || tool.mcp === true || tool.title.startsWith("mcp__")) return;
    const images = acpToolImages(tool.content);
    const sent = tool.images ?? 0;
    if (images.length <= sent) return;
    tool.images = images.length;
    images.slice(sent).forEach((image, index) => {
      this.emit({
        type: "item.image",
        runId,
        nativeKey: `i:t:${id}:${sent + index}`,
        mimeType: image.mimeType,
        data: image.data,
      });
    });
  }

  /**
   * 生图工具只回落盘路径、不回传图片数据时(grok,见 `AcpAdapterOptions.imageFileResults`),自己把文件
   * 读出来发成 `item.image`。读文件有安全闸(`readImageFile`:只允许会话 cwd 和配置的目录、文件头必须是
   * 认得的图片),过不去静默跳过;同一个路径只发一次。
   */
  private emitToolImageFiles(runId: string, id: string, tool: ToolState): void {
    const options = this.imageFileResults;
    if (options === undefined || tool.kind === "read" || tool.mcp === true) return;
    const paths = toolImageFilePaths(tool.content, tool.rawOutput);
    if (paths.length === 0) return;
    const sent = tool.imageFilePaths ?? [];
    tool.imageFilePaths = sent;
    const roots = [this.cwd, ...(options.roots ?? [])];
    for (const path of paths) {
      if (sent.includes(path)) continue;
      const image = readImageFile(path, roots);
      if (image === null) continue;
      sent.push(path);
      this.emit({
        type: "item.image",
        runId,
        nativeKey: `i:t:${id}:f:${sent.length - 1}`,
        mimeType: image.mimeType,
        data: image.data,
      });
    }
  }

  /**
   * agent 要用户在浏览器里打开一个链接(URL 模式表单,比如 MCP 服务的 OAuth 登录)。只收回合里的、http(s) 的;
   * 用户选打开(界面打开链接)回 accept,取消回 decline。agent 发 `elicitation/complete` 说完成了就收掉卡片。
   */
  private openUrlRequest(
    rpcId: string,
    params: UrlElicitationParams,
    reply: (result: unknown) => void,
  ): void {
    const runId = this.runId;
    const url = typeof params.url === "string" ? params.url : "";
    if (runId === null || !/^https?:\/\//i.test(url)) return reply({ action: "cancel" });
    const nativeKey = `u:${rpcId}`;
    const message = typeof params.message === "string" ? params.message.trim() : "";
    this.permissions.set(nativeKey, {
      respond: (optionId) =>
        reply({ action: optionId === URL_OPTIONS[0].optionId ? "accept" : "decline" }),
      cancel: () => reply({ action: "cancel" }),
      runId,
      ...(typeof params.elicitationId === "string" ? { elicitation: params.elicitationId } : {}),
    });
    this.emit({
      type: "request.opened",
      runId,
      nativeKey,
      title: message === "" ? url : message,
      options: URL_OPTIONS,
      url,
    });
  }

  /** agent 说这个 URL 模式表单已经完成(用户在浏览器里登录好了):还开着的卡片收掉,请求按接受回掉。 */
  private completeUrlRequest(elicitationId: string): void {
    for (const [nativeKey, pending] of this.permissions) {
      if (pending.elicitation !== elicitationId) continue;
      this.permissions.delete(nativeKey);
      pending.respond(URL_OPTIONS[0].optionId, undefined);
      this.emit({ type: "request.closed", runId: pending.runId, nativeKey });
    }
  }

  /**
   * agent 不再等某个请求的回答(`$/cancel_request`;codex-acp 在它停止等待的审批、提问上发):按取消回掉
   * (协议要求被取消的请求仍要有回复),卡片收掉。不挡回合的提问回合结束后也可能被撤回。
   */
  private withdrawRequest(rpcId: string): void {
    for (const prefix of ["p", "q", "u"]) {
      const nativeKey = `${prefix}:${rpcId}`;
      const pending = this.permissions.get(nativeKey);
      if (pending === undefined) continue;
      this.permissions.delete(nativeKey);
      try {
        pending.cancel();
      } catch {
        // 连接已断开
      }
      this.emit({
        type: "request.closed",
        runId: pending.runId,
        nativeKey,
        ...(pending.background === true ? { background: true as const } : {}),
      });
    }
  }

  /** agent 向用户提问(表单请求)。永远交给用户,不按权限模式自动回答。 */
  private openQuestions(
    rpcId: string,
    params: ElicitationFormParams,
    reply: (result: unknown) => void,
  ): void {
    const runId = this.runId;
    if (runId === null) return reply({ action: "cancel" });
    const form = parseFormElicitation(params);
    const nativeKey = `q:${rpcId}`;
    const background = isBackgroundQuestion(params._meta);
    this.permissions.set(nativeKey, {
      respond: (optionId, answers) => reply(form.result(optionId, answers)),
      cancel: () => reply({ action: "cancel" }),
      runId,
      ...(background ? { background: true as const } : {}),
    });
    this.emit({
      type: "request.opened",
      runId,
      nativeKey,
      title: form.title === "" ? "Question" : form.title,
      options: QUESTION_OPTIONS,
      questions: form.questions,
      ...(background ? { background: true as const } : {}),
    });
  }

  private openPermission(
    rpcId: string,
    params: PermissionParams,
    reply: (result: unknown) => void,
  ): void {
    const runId = this.runId;
    if (runId === null) return reply({ outcome: { outcome: "cancelled" } });
    const toolId = params.toolCall?.toolCallId;
    const options: ReadonlyArray<PermissionOption> = params.options ?? [];
    const tracked = toolId === undefined ? undefined : this.tools.get(toolId);
    const call = params.toolCall;
    const kind = call?.kind ?? tracked?.kind ?? undefined;
    // 退出计划模式(或其他切换模式)的请求:带上计划正文,画成计划卡片
    const plan =
      kind === "switch_mode"
        ? proposedPlanOf({
            rawInput: call?.rawInput ?? tracked?.rawInput,
            content: call?.content ?? tracked?.content,
          })
        : undefined;
    // 按线程的权限模式自动处理:批准的直接答复,工具调用照常显示在时间线里;其余才弹审批卡片
    if (this.runtimeMode !== null) {
      const auto = autoPermissionOption(
        this.runtimeMode,
        {
          kind,
          paths: permissionPaths({
            locations: call?.locations,
            content: call?.content ?? tracked?.content,
            rawInput: call?.rawInput ?? tracked?.rawInput,
          }),
          options,
        },
        this.cwd,
      );
      if (auto !== null) return reply({ outcome: { outcome: "selected", optionId: auto } });
    }
    const nativeKey = `p:${rpcId}`;
    this.permissions.set(nativeKey, {
      respond: (optionId) => reply({ outcome: { outcome: "selected", optionId } }),
      cancel: () => reply({ outcome: { outcome: "cancelled" } }),
      runId,
    });
    this.emit({
      type: "request.opened",
      runId,
      nativeKey,
      title:
        (typeof call?.title === "string"
          ? acpToolTitle(
              call.title,
              singleLocation(call.locations, this.cwd) ?? tracked?.location,
              this.cwd,
            )
          : tracked?.title) ?? "Permission request",
      options: params.options ?? [],
      ...(plan === undefined ? {} : { plan }),
    });
  }
}
