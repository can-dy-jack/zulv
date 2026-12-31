// 适配器边界:上层(编排、摄取、界面)只认这个接口,不认具体协议,更不按 provider 名字分支。

import {
  QUESTION_SKIP_OPTION,
  QUESTION_SUBMIT_OPTION,
  URL_CANCEL_OPTION,
  URL_OPEN_OPTION,
} from "@zulv/contracts";

/** provider 真正支持的能力。只声明真的支持的,上层按能力降级。 */
/** 线程的权限模式(和 contracts 的 `RuntimeMode` 同一组取值)。 */
export type RuntimeMode =
  | "approval-required"
  | "auto-accept-edits"
  | "smart-approve"
  | "full-access";

/** 会话的计划模式支持:native = agent 有原生的计划模式(`setPlanMode` 可用);none = 没有。 */
export type PlanModeSupport = "native" | "none";

/** agent 提的一个问题(和 contracts 的 `RuntimeQuestion` 同一形状)。 */
export interface QuestionInfo {
  readonly key: string;
  readonly header?: string;
  readonly prompt?: string;
  readonly kind: "single" | "multi" | "text";
  readonly options: ReadonlyArray<{
    readonly value: string;
    readonly label: string;
    readonly description?: string;
  }>;
  readonly allowOther: boolean;
  readonly required?: boolean;
  readonly multiline?: boolean;
  readonly initialText?: string;
}

/** 提问请求的两个固定选项:提交(用户回答了)、跳过(告诉 agent 用户没有回答)。 */
export const QUESTION_OPTIONS = [
  { optionId: QUESTION_SUBMIT_OPTION, name: "Submit", kind: "allow_once" },
  { optionId: QUESTION_SKIP_OPTION, name: "Skip", kind: "reject_once" },
] as const;

/** 打开链接请求的两个固定选项(界面按 id 显示译文)。 */
export const URL_OPTIONS = [
  { optionId: URL_OPEN_OPTION, name: "Open", kind: "allow_once" },
  { optionId: URL_CANCEL_OPTION, name: "Cancel", kind: "reject_once" },
] as const;

/** 用户对一个问题的回答(和 contracts 的 `RuntimeAnswer` 同一形状)。 */
export interface AnswerInfo {
  readonly key: string;
  readonly values: ReadonlyArray<string>;
  readonly other?: string;
}

/** 待办清单的一项(ACP 的 `plan` 更新)。 */
export interface PlanEntryInfo {
  readonly content: string;
  readonly priority: "high" | "medium" | "low";
  readonly status: "pending" | "in_progress" | "completed";
}

export interface ProviderCapabilities {
  /** 会向用户请求权限(`request.opened`)。为 false 时工具调用由 provider 直接执行,界面不能承诺"可拒绝"。 */
  readonly approvals: boolean;
  /** 认 `/goal`,停止回合时能顺带停掉目标。 */
  readonly goals?: boolean;
  /** 计划模式:适配器事先就知道(pi 没有)时写;ACP 要开了会话才知道,不写。 */
  readonly planMode?: PlanModeSupport;
  /**
   * 原生分支:会发 `turn.anchor`,`openSession` 认 `branch`(回退、分支到新对话时在原会话上截断 / 复制,
   * 不用把对话写成文字交接)。
   */
  readonly branching?: boolean;
}

/**
 * 工具调用的原始详情,适配器每次给出当前的全部(不是增量)。服务端负责截断、算 diff、单独存储,
 * 所以这里原样给就行。
 */
export interface ToolDetailInput {
  /** 命令行,或参数的 JSON。 */
  readonly input?: string;
  readonly outputs: ReadonlyArray<
    | { readonly type: "text"; readonly text: string }
    | {
        readonly type: "diff";
        readonly path: string;
        /** null:新文件。 */
        readonly oldText: string | null;
        readonly newText: string;
      }
    | {
        /** agent 自己算好的 unified diff(可以带 `---` / `+++` 文件头),行号是文件里真实的行号。 */
        readonly type: "patch";
        readonly path: string;
        readonly patch: string;
      }
  >;
}

/** agent 公布的一条斜杠命令;用法是发一段以 `/name` 开头的文字。 */
export interface SlashCommandInfo {
  /** 不含前导 `/`。 */
  readonly name: string;
  readonly description?: string;
  /** 收参数时有(`hint` 是参数提示);确定不收参数就没有这个字段。 */
  readonly input?: { readonly hint?: string };
  /** 命令从哪来(菜单按它分组):扩展命令、提示词模板、技能;agent 不分就没有。 */
  readonly source?: "extension" | "prompt" | "skill";
  /** 来自用户级还是项目级的配置。 */
  readonly scope?: "user" | "project";
}

export type AdapterEvent =
  | {
      readonly type: "item.updated";
      readonly runId: string;
      readonly nativeKey: string;
      readonly item: {
        readonly type: "assistant_message" | "reasoning" | "tool_call";
        readonly status: "running" | "completed" | "failed";
        readonly text: string;
        readonly tool: {
          readonly kind: string;
          readonly nativeId: string;
          /** 派出子 agent 的调用。 */
          readonly subagent?: true;
          /** 子 agent 内部的调用:派出它的那个调用的 `nativeId`。 */
          readonly parentId?: string;
        } | null;
        /** 只有工具调用有;没有任何输入输出时不给。 */
        readonly detail?: ToolDetailInput;
        /**
         * 工具真正执行用了多久(agent 自己量的,结束时给)。有它就按它算工具时间,而不是从卡片第一次出现算起
         * (模型还在生成参数时卡片就出来了)。
         */
        readonly durationMs?: number;
        /** 退出计划模式的工具调用带的计划正文(Markdown)。 */
        readonly proposedPlan?: string;
      };
    }
  | {
      /** agent 的待办清单(整份替换);同一个 `nativeKey` 是同一份清单。 */
      readonly type: "plan.updated";
      readonly runId: string;
      readonly nativeKey: string;
      readonly entries: ReadonlyArray<PlanEntryInfo>;
    }
  | {
      /**
       * agent 自己进入或退出了计划模式(例如用户批准了计划,agent 切到实施用的模式)。不属于某个回合。
       * 退出计划时 agent 所处的权限档能对应上线程的权限模式,就带上 `runtimeMode`。
       */
      readonly type: "mode.changed";
      readonly planMode: boolean;
      readonly runtimeMode?: RuntimeMode;
    }
  | {
      /**
       * agent 自己换了模型或思考强度(用户在 agent 里打的换模型命令、进计划模式换成计划用的模型、额度不够换方案等),
       * 不是响应我们的 `setModel` / `setThinkingLevel`。不属于某个回合;只带变了的那项。
       */
      readonly type: "model.changed";
      readonly modelId?: string;
      readonly thinkingLevel?: string;
    }
  | {
      /** agent 回传的一张图片(base64);服务端存成附件,时间线里显示在这条消息里。 */
      readonly type: "item.image";
      readonly runId: string;
      readonly nativeKey: string;
      readonly mimeType: string;
      readonly data: string;
    }
  | {
      readonly type: "item.delta";
      readonly runId: string;
      readonly nativeKey: string;
      readonly itemType: "assistant_message" | "reasoning";
      readonly text: string;
    }
  | {
      readonly type: "request.opened";
      readonly runId: string;
      readonly nativeKey: string;
      readonly title: string;
      readonly options: ReadonlyArray<{
        readonly optionId: string;
        readonly name: string;
        readonly kind: string;
      }>;
      /** 退出计划模式的请求:agent 提出的计划正文(Markdown)。 */
      readonly plan?: string;
      /** 提问请求:agent 要用户回答的问题;选项固定是 submit / skip。 */
      readonly questions?: ReadonlyArray<QuestionInfo>;
      /** 不挡回合的提问(见 `RuntimeRequest.background`):回合不进入等待,回合结束后适配器也不撤回它。 */
      readonly background?: true;
      /** 要用户在浏览器里打开的链接(见 `RuntimeRequest.url`);选项是 `URL_OPTIONS`。 */
      readonly url?: string;
    }
  | {
      /**
       * agent 自己撤回了还没回答的请求 `nativeKey`(例如等到超时、按默认值处理了)。上层把卡片收掉;
       * 之后再对它 `respondToRequest` 什么都不做。
       */
      readonly type: "request.closed";
      readonly runId: string;
      readonly nativeKey: string;
      /** 撤回的是不挡回合的提问(回合可能已经结束;也不算等待)。 */
      readonly background?: true;
    }
  | {
      /**
       * 上下文用量(ACP 的 `usage_update`、pi 的 `get_session_stats`)。不属于某个回合:
       * 接回会话之后、回合之间也可能来。
       */
      readonly type: "context.updated";
      readonly used: number;
      readonly size: number | null;
      readonly cost?: { readonly amount: number; readonly currency: string };
      /** token 构成(不含缓存的输入、缓存读、缓存写);agent 没上报就不带。 */
      readonly cache?: {
        readonly input: number;
        readonly read: number;
        readonly write?: number;
      };
    }
  | {
      /**
       * 只知道上下文占了窗口的百分之几(0–100)的 agent(Kiro);token 数由服务端按窗口大小换算。
       * 不属于某个回合。
       */
      readonly type: "context.percent";
      readonly percent: number;
    }
  | {
      /**
       * agent 预测的用户下一条消息(整份替换);`null` = 没有或被撤回(用户发了新 prompt、agent 又开始干活)。
       * 不属于某个回合:一轮结束后才来。
       */
      readonly type: "promptSuggestion.updated";
      readonly text: string | null;
    }
  | {
      /** agent 自己给会话起的(或更新的)标题;可能先是首条消息的截断,之后才换成真正的标题。不属于某个回合。 */
      readonly type: "title.updated";
      readonly text: string;
    }
  | {
      /** 一次上下文压缩的进展;同一个 `nativeKey` 是同一次压缩。`summary` 给了就是完整的最新摘要。 */
      readonly type: "compaction.updated";
      readonly runId: string;
      readonly nativeKey: string;
      readonly status: "running" | "completed" | "failed" | "cancelled";
      /** agent 自己按阈值/溢出压缩的是 auto;响应 `compact()` 的是 manual。 */
      readonly trigger: "manual" | "auto";
      readonly summary?: string;
      readonly tokensBefore?: number;
      readonly tokensAfter?: number;
      readonly error?: string;
    }
  | {
      /** agent 公布的斜杠命令变了(整份替换)。不属于某个回合。 */
      readonly type: "commands.updated";
      readonly commands: ReadonlyArray<SlashCommandInfo>;
    }
  | {
      /**
       * agent 没等 `startTurn` 就自己开始了一个回合(例如 Codex 的 goal 续轮):`runId` 由适配器起,
       * 之后这个回合的事件都带它,结束时发 `turn.terminal`。上层据此建一个没有用户消息的 run。
       */
      readonly type: "turn.started";
      readonly runId: string;
      readonly origin: "agent";
    }
  | {
      /** 这个回合在追目标(原文不知道时是空串);null:不追了。停止时的变化走 `goal.stopped`。 */
      readonly type: "goal.updated";
      readonly runId: string;
      readonly objective: string | null;
      /** 这次是用户的 `/goal` 设下或接回了目标;agent 续跑同一个目标不带。 */
      readonly started?: true;
    }
  | {
      /** 用户停止了一个在追目标的回合,适配器顺带让 agent 暂停或清除目标(发在 `turn.terminal` 之前)。 */
      readonly type: "goal.stopped";
      readonly runId: string;
      readonly action: "pause" | "clear";
      /** 目标原文,不知道时是空串。 */
      readonly objective: string;
      /** false:没停住,下一条消息后 agent 可能接着追目标。 */
      readonly ok: boolean;
    }
  | {
      /**
       * 一个回合(`startTurn` 发出的那次 prompt)消耗的 token。只在 agent 真的上报了才发,不上报 ≠ 0。
       * 各项互不重叠:`input` 不含缓存部分,`reasoning` 是 `output` 的子集(只用于展示)。
       * 用于用量统计(`apps/server/src/usage`),和上下文占用(`context.updated`)无关。
       */
      readonly type: "turn.usage";
      readonly runId: string;
      /** 至少一项。`byModel` 为 false 时只有一项(整个回合的合计)。 */
      readonly parts: ReadonlyArray<{
        readonly tokens: {
          readonly input: number;
          readonly cacheRead: number;
          readonly cacheWrite: number;
          readonly output: number;
          readonly reasoning: number;
        };
        /** agent 自己说的模型名。 */
        readonly model?: string;
        /** agent 上报的真实费用(美元);大多数 agent 没有。 */
        readonly costUsd?: number;
      }>;
      /**
       * true:`parts` 是 agent 给的按模型拆分(一个回合可能用了好几个模型,例如主模型加子 agent 的小模型),
       * 每项的 `model` 就是实际用的模型;false:整个回合的合计,`model` 只是拿不到 zulv 记录的模型时的兜底。
       */
      readonly byModel: boolean;
    }
  | {
      /**
       * 一个回合消耗的点数(credits 这类 agent 自己的计费单位,不是美元)。只在 agent 真的上报了才发;
       * 一个回合可能发好几次(每个 prompt 回合一次),上层累加。现在有 Kiro(`turn_completion` 的
       * `promptTurnSummaries`,回合增量)和 Qoder(`session/prompt` 响应里的会话累计,`sessionTotal`)。
       */
      readonly type: "turn.credits";
      readonly runId: string;
      /**
       * true:`amount` 是这个 agent 会话到目前为止的累计,不是这一次的增量;上层按 `nativeSessionId`
       * 记住上一次的累计、做差后再记(Qoder)。不给就是增量。
       */
      readonly sessionTotal?: boolean;
      /** 按单位分开;`unit` 是 agent 给的单数名(`credit`),`unitPlural` 是复数名。 */
      readonly credits: ReadonlyArray<{
        readonly amount: number;
        readonly unit: string;
        readonly unitPlural?: string;
      }>;
    }
  | {
      /**
       * `steerTurn` 送的那条插话真的进了回合 `runId`(之后的输出是在回应它)。和回合其它事件同一条流,
       * 上层据此把这条消息放进这个回合的时间线。
       */
      readonly type: "turn.steered";
      readonly runId: string;
      readonly steerId: string;
    }
  | {
      /**
       * agent 在回合里给用户看的一句说明(pi 扩展的 `notify`、扩展出错、扩展发的可见消息)。原文,不翻译;
       * 时间线里是一条回合内的提示。
       */
      readonly type: "notice.added";
      readonly runId: string;
      readonly text: string;
    }
  | {
      /**
       * 回合 `runId` 的提示词在 agent 原生会话里的位置(pi:这条用户消息的 entry id)。回退到这个回合、
       * 或分支时要丢掉它,就把它作为 `OpenSessionInput.branch.before` 传回来。可能在回合结束后才到。
       */
      readonly type: "turn.anchor";
      readonly runId: string;
      readonly anchor: string;
    }
  | {
      /**
       * 模型请求出错后 agent 自己在重试(限流、过载、5xx)。同一个 `nativeKey` 是同一轮重试:
       * `waiting` 每次重试前发一次(`delayMs` 后开始第 `attempt` 次),最后以 `succeeded` / `failed` /
       * `cancelled`(用户停了回合)结束。`error` 是让它重试的那个错误。
       */
      readonly type: "retry.updated";
      readonly runId: string;
      readonly nativeKey: string;
      readonly status: "waiting" | "succeeded" | "failed" | "cancelled";
      readonly attempt: number;
      /** agent 没说最多重试几次(opencode)就没有。 */
      readonly maxAttempts?: number;
      /** 只有 `waiting` 有;agent 没说要等多久(Codex 的重连)就没有。 */
      readonly delayMs?: number;
      readonly error: string;
    }
  | {
      readonly type: "turn.terminal";
      readonly runId: string;
      readonly status: "completed" | "interrupted" | "failed";
      readonly error: string | null;
      /**
       * 正常结束但是被上限截住的:`output` 回答写到输出长度上限被截断,`requests` 回合里调模型的次数到了上限。
       * 只在 `completed` 时有意义。
       */
      readonly limit?: "output" | "requests";
    };

/** 会话的压缩能力。 */
export interface CompactionSupport {
  /** agent 自己能压缩(`compact()` 可用);否则由上层兜底。 */
  readonly native: boolean;
  /** 原生压缩时能带保留说明。 */
  readonly instructions: boolean;
  /** 快满时 agent 会自己压缩。 */
  readonly automatic: boolean;
}

export interface ProviderSession {
  /** 发出去就返回,不等回合结束;回合的结束走 onEvent 的 turn.terminal。 */
  startTurn(input: {
    runId: string;
    text: string;
    /** 随这条消息发的图片(base64);只有 agent 收图片时才会带。 */
    images?: ReadonlyArray<{ readonly mimeType: string; readonly data: string }>;
  }): void;
  interruptTurn(): void;
  /**
   * 把用户起的线程标题写进 agent 自己的会话记录(这样在 agent 自己的历史里也认得出);agent 不支持就什么都不做,
   * 和上次写的一样也不重复写。
   */
  setTitle?(title: string): Promise<void>;
  /** 会话支不支持回合中途插话(`steerTurn` 可用);没实现就是不支持。 */
  steering?(): boolean;
  /**
   * 把一条消息插进正在跑的回合 `runId`(agent 在下一个工具边界或下一次请求模型前读到)。
   * true:agent 接下了,真正送进回合时发 `turn.steered`;false:没接(没有能接的回合、不支持、出错),
   * 消息没被消费,调用方照常排队。
   */
  steerTurn?(input: {
    runId: string;
    steerId: string;
    text: string;
    images?: ReadonlyArray<{ readonly mimeType: string; readonly data: string }>;
  }): Promise<boolean>;
  /** `answers` 只有提问请求选 submit 时才有。 */
  respondToRequest(input: {
    nativeKey: string;
    optionId: string;
    answers?: ReadonlyArray<AnswerInfo>;
  }): void;
  onEvent(listener: (event: AdapterEvent) => void): void;
  /**
   * 把会话换到另一个模型,对之后的回合生效;已经是它就什么都不做。agent 拒绝就 reject,会话保持原样。
   * 调用方保证此时没有回合在跑。
   */
  setModel(model: string): Promise<void>;
  /**
   * 把会话换到另一档思考强度,对之后的回合生效;已经是它、或 agent 没有思考强度这个概念就什么都不做。
   * 强度不在当前模型的可选列表里也不报错(保持原样)。调用方保证此时没有回合在跑。
   */
  setThinkingLevel(level: string): Promise<void>;
  /**
   * 应用线程的权限模式:权限请求立刻按它处理(有回合在跑也行);agent 有对应的原生模式就同时切过去。
   * 原生模式 agent 不接受就 reject,但对请求的处理已经生效。没有权限请求的 provider 什么都不做。
   */
  setRuntimeMode(mode: RuntimeMode): Promise<void>;
  /**
   * 原生模式切换会写穿 agent 自己的全局配置时(目前只有 fx,0.0.20 实测:改 mode 配置项会改写它
   * 全局 settings 里的 permission_mode,终端里直接用也跟着变),适配器把切成功的模式记下待提示;
   * 这里取出来并清空,没有就 null。没有这类副作用的 agent 不实现。
   */
  consumeGlobalModeSwitch?(): RuntimeMode | null;
  /**
   * 进入或退出计划模式(有回合在跑也行)。退出时回到线程权限模式对应的原生模式。
   * agent 没有计划模式(`planMode()` 为 none)就什么都不做;agent 拒绝就 reject。
   */
  setPlanMode?(on: boolean): Promise<void>;
  /** 会话的计划模式支持;没实现就是 none。 */
  planMode?(): PlanModeSupport;
  /**
   * 会话是否声明了 smart-approve 原生模式(agent 自己的分类器审批,如 Mistral Vibe)。
   * 上层据此学习agent 支持情况、决定界面要不要提供 smart-approve 这一档;没实现就是 false。
   */
  smartApprove?(): boolean;
  /** 把会话换到另一档上下文大小(tokens);当前模型没有这一档、或 agent 不能选就什么都不做。调用方保证此时没有回合在跑。 */
  setContextWindow(tokens: number): Promise<void>;
  /**
   * 开关 Claude Code 的 Ultracode(让它自行编排多个子任务)。会话不支持(`modelState().ultracode` 不是 true)、
   * 或已经是这个状态就什么都不做;agent 拒绝就 reject。调用方保证此时没有回合在跑。
   */
  setUltracode?(on: boolean): Promise<void>;
  /**
   * 把会话换到另一档速度(`modelState().speed` 里的 id)。当前模型没有这一档、或已经是它就什么都不做;
   * agent 拒绝就 reject。调用方保证此时没有回合在跑。
   */
  setSpeed?(speed: string): Promise<void>;
  /** 会话眼下的压缩能力(ACP 会在 agent 公布命令之后变化)。 */
  compaction(): CompactionSupport;
  /**
   * 让 agent 自己压缩上下文(只有 `compaction().native` 时可用)。和 `startTurn` 一样发出去就返回,
   * 以 `turn.terminal` 结束;期间的进展走 `compaction.updated`。
   */
  compact?(input: { runId: string; instructions?: string }): void;
  /**
   * agent 眼下公布的斜杠命令;还不知道(agent 没说过、或不支持列出命令)就是 null。
   * 之后的变化走 `commands.updated` 事件。
   */
  commands?(): ReadonlyArray<SlashCommandInfo> | null;
  /** 新开的会话:等 agent 把能力(命令列表)说完,最多等 `ms` 毫秒。 */
  whenReady?(ms: number): Promise<void>;
  /**
   * 让 agent 报一次上下文构成(Claude 的 `/context` 本地命令,不调模型)。只有支持的会话才有这个方法;
   * 有回合在跑、超时或读不懂就是 null。探测期间发来的 `startTurn` 会等它结束再发。
   */
  inspectContext?(): Promise<ContextBreakdownInfo | null>;
  /** 会话眼下的模型和思考强度(含当前模型可选的强度列表);不知道就是 null。服务端据此记住"这个模型有哪几档强度"。 */
  modelState(): SessionModelState;
  /** provider 自己的会话 id;存下来,服务端重启后用它接回原来的对话。 */
  readonly nativeSessionId: string;
  /** 这次是接回了此前的对话(true),还是开了新会话(false)。 */
  readonly resumed: boolean;
  /** 这个会话收不收图片:false = agent 没声明(带图的回合会失败);没有这个字段就当作收。 */
  readonly acceptsImages?: boolean;
  /** 底层 agent 进程的 pid(找它起的开发服务器在监听哪些端口用);不是子进程(测试替身)或已经没了就是 null。 */
  pid?(): number | null;
  /** 底层进程退出(含主动 close)时调用一次。 */
  onClosed(listener: () => void): void;
  close(): Promise<void>;
}

/** 上下文里各部分占了多少(和 contracts 的 `ContextBreakdown` 同一形状,不含时间和 agent)。 */
export interface ContextBreakdownInfo {
  readonly categories: ReadonlyArray<{
    readonly key:
      | "systemPrompt"
      | "systemTools"
      | "deferredTools"
      | "mcpTools"
      | "customAgents"
      | "memoryFiles"
      | "skills"
      | "messages"
      | null;
    readonly label: string;
    readonly tokens: number;
    /**
     * 占模型窗口的百分比(0–100)。给了它的(Kiro),`tokens` 不作数:服务端按窗口换算,
     * 换算前 `size` / `used` 也不作数。
     */
    readonly percent?: number;
  }>;
  readonly used: number;
  readonly size: number | null;
  readonly free?: number;
  readonly reserved?: number;
  readonly model?: string;
}

/**
 * 让 agent 接上的 MCP 服务:zulv 自己的(HTTP)和插件带的(stdio / HTTP / SSE)。
 * agent 不支持的传输方式由适配器过滤掉,不硬塞(有的 agent 收到不认识的会让整个建会话失败)。
 */
export type McpServerConfig =
  | {
      readonly type: "http" | "sse";
      readonly name: string;
      readonly url: string;
      readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>;
    }
  | {
      readonly type: "stdio";
      readonly name: string;
      /** 可执行文件(绝对路径);ACP 的 stdio 没有工作目录,需要的由 zulv 的启动脚本切换。 */
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: ReadonlyArray<{ readonly name: string; readonly value: string }>;
    };

/**
 * 给一个会话额外带上的东西(插件的技能和 hooks 按各 agent 的方式投递时用):追加的环境变量和启动参数、
 * ACP 的 `_meta`(`session/new` / `load` / `resume` / `fork` 都带)和 `additionalDirectories`。
 * 一次性会话、读模型和命令列表的临时会话不带。
 */
export interface SessionExtras {
  readonly env?: Readonly<Record<string, string>>;
  readonly args?: ReadonlyArray<string>;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly additionalDirectories?: ReadonlyArray<string>;
}

/** 这个 agent 收哪些 MCP 传输方式。 */
export interface McpTransports {
  readonly stdio: boolean;
  readonly http: boolean;
  readonly sse: boolean;
}

export type RemoteMcpServerConfig = Extract<McpServerConfig, { readonly type: "http" | "sse" }>;

export type Modality = "text" | "image" | "audio" | "video" | "pdf";

/** 一档思考强度;`id` 原样回传给 agent。 */
export interface ThinkingLevelInfo {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
}

/** 模型的能力;agent 不知道的字段就不写。 */
export interface ModelCapabilitiesInfo {
  readonly contextWindow?: number;
  readonly maxOutput?: number;
  readonly input?: ReadonlyArray<Modality>;
  readonly output?: ReadonlyArray<Modality>;
  readonly reasoning?: boolean;
  /** agent 让用户选的上下文大小(升序)。 */
  readonly contextWindows?: ReadonlyArray<number>;
  readonly thinkingLevels?: ReadonlyArray<ThinkingLevelInfo>;
  readonly defaultThinkingLevel?: string;
  /** agent 让用户选的速度档(第一项是标准速度;形状和强度一样,`id` 原样回传)。 */
  readonly speeds?: ReadonlyArray<ThinkingLevelInfo>;
}

/** 适配器直接上报的模型价格(如 pi 的 `get_available_models` 自带 `cost`)。 */
export interface ModelPricingInfo {
  readonly tier?: "low" | "medium" | "high";
  readonly input?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly output?: number;
  readonly multiplier?: number;
  readonly multiplierUnit?: string;
}

/** agent 声明的一个可选模型。`id` 原样回传给 agent,不解释。 */
export interface ModelInfo {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** agent 在分组选项里给的分组名(ACP 的 grouped select);没有就是平铺。 */
  readonly group?: string;
  readonly capabilities?: ModelCapabilitiesInfo;
  readonly pricing?: ModelPricingInfo;
}

/** 会话眼下用的模型,以及它的思考强度(`thinking` 为 null = agent 没有这个概念或没说)和可选的上下文大小。 */
export interface SessionModelState {
  readonly modelId: string | null;
  readonly context?: {
    readonly current: number | null;
    readonly available: ReadonlyArray<number>;
  } | null;
  readonly thinking: {
    readonly current: string | null;
    readonly available: ReadonlyArray<ThinkingLevelInfo>;
  } | null;
  /** 当前模型能不能开 Ultracode;agent 还没把能力说完(命令列表没到)时没有这个字段。 */
  readonly ultracode?: boolean;
  /** 当前模型可选的速度档(第一项是标准速度);agent 没有速度档时没有这个字段。 */
  readonly speed?: {
    readonly current: string | null;
    readonly available: ReadonlyArray<ThinkingLevelInfo>;
  };
}

/** agent 当前能选的模型,以及它自己的默认(当前)模型;不支持选模型就是空列表。 */
export interface ModelCatalog {
  readonly models: ReadonlyArray<ModelInfo>;
  readonly currentId: string | null;
}

/** `inspect` 的结果:agent 能起来;版本和登录状态(不知道就是 null / unknown)。起不来由 `inspect` 抛错。 */
export interface ProviderInspection {
  readonly version: string | null;
  readonly auth: "authenticated" | "unauthenticated" | "unknown";
  /** 已登录时 agent 报告的账号(标签、补充说明);agent 不报告就没有。 */
  readonly account?: { readonly label: string; readonly detail?: string };
  /** 没登录时说明怎么办(英文兜底)。 */
  readonly message?: string;
}

export interface InspectInput {
  readonly cwd: string;
  /**
   * 默认只做不开会话的检查(握手、读状态)。`deep` 才允许开一个临时会话来确认登录状态,
   * 只在用户主动刷新时用:会话可能让 agent 启动 MCP、跑 hook,后台定时检查不该碰它。
   */
  readonly deep: boolean;
}

export interface OpenSessionInput {
  /** 要用的模型 id(来自 `listModels`);不传就用 agent 自己的默认。agent 拒绝时 openSession 失败。 */
  readonly model?: string;
  /** 要用的思考强度;当前模型不支持就忽略(不报错)。 */
  readonly thinkingLevel?: string;
  /** 要用的上下文大小(tokens);当前模型不能选就忽略(不报错)。 */
  readonly contextWindow?: number;
  /** 线程的权限模式;不传就是不干预(agent 自己的模式,权限请求都问用户)。 */
  readonly runtimeMode?: RuntimeMode;
  /** 一开始就进入计划模式;agent 没有计划模式就忽略。 */
  readonly planMode?: boolean;
  /**
   * 要接给 agent 的 MCP 服务。是个函数:每次调用都会签发新的令牌,所以适配器只在确实要传的时候才调用它,
   * 并告诉它这个 agent 收哪些传输方式,调用方据此不白白签发用不上的凭据(agent 不收 HTTP 就不签 zulv 的令牌)。
   */
  readonly mcpServers?: (transports: McpTransports) => ReadonlyArray<McpServerConfig>;
  /** 会话额外带上的东西(见 `SessionExtras`);开会话时调用一次,一次性会话不调。 */
  readonly extras?: () => Promise<SessionExtras>;
  readonly threadId: string;
  readonly cwd: string;
  /**
   * 一次性的会话(给起标题这类后台小任务用):不接 MCP、不接回旧会话,也不该留在 agent 自己的会话列表里
   * (关闭时尽量删掉)。
   */
  readonly ephemeral?: boolean;
  /** 没给 `model` 时,按 agent 声明的模型清单挑一个(例如便宜的小模型);返回 undefined 就用 agent 自己的默认。 */
  readonly pickModel?: (catalog: ModelCatalog) => string | undefined;
  /** 上次存下的 `nativeSessionId`。provider 能接回就接回;接不回就开新会话(`resumed` 为 false),不报错。 */
  readonly resume?: string;
  /**
   * 原生分支(只给 `capabilities.branching` 的适配器):`from` 复制这个会话成一个新会话(分支到新对话,
   * 不和 `resume` 一起给);`before` 把会话截到这个锚点(`turn.anchor`)之前,截出来的是新会话(原地截断的
   * agent,如 Claude 的 `session/rewind`,id 不变)。做到了 `nativeSessionId` 就是截完的会话,截完还有对话时
   * `resumed` 为 true;做不到就开新会话、`resumed` 为 false,不报错(不能接回原会话)。
   */
  readonly branch?: { readonly from?: string; readonly before?: string };
}

export interface ProviderAdapter {
  /** 存会话 id 时的命名空间:换了 provider,旧 id 不会被拿去用。 */
  readonly id: string;
  readonly capabilities: ProviderCapabilities;
  openSession(input: OpenSessionInput): Promise<ProviderSession>;
  /** 开一个临时会话读出 agent 的模型列表再关掉。会 spawn 进程,只在用户打开模型选择时才调。 */
  listModels(input: { readonly cwd: string }): Promise<ModelCatalog>;
  /**
   * 开一个临时会话读出 agent 在 `cwd` 里的斜杠命令再关掉(会 spawn 进程)。只在输入框里敲 `/`、
   * 又没有新近的列表时才调;不支持列出命令的 provider 不实现。
   */
  listCommands?(input: { readonly cwd: string }): Promise<ReadonlyArray<SlashCommandInfo>>;
  /** 检查 agent 能不能起来、版本和登录状态(会 spawn 进程)。起不来就 reject,message 给人看。 */
  inspect(input: InspectInput): Promise<ProviderInspection>;
}
