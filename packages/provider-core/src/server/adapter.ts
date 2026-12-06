// 适配器边界:上层(编排、摄取、界面)只认这个接口,不认具体协议,更不按 provider 名字分支。

/** provider 真正支持的能力。只声明真的支持的,上层按能力降级。 */
export interface ProviderCapabilities {
  /** 会向用户请求权限(`request.opened`)。为 false 时工具调用由 provider 直接执行,界面不能承诺"可拒绝"。 */
  readonly approvals: boolean;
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
        readonly tool: { readonly kind: string; readonly nativeId: string } | null;
      };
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
    }
  | {
      readonly type: "turn.terminal";
      readonly runId: string;
      readonly status: "completed" | "interrupted" | "failed";
      readonly error: string | null;
    };

export interface ProviderSession {
  /** 发出去就返回,不等回合结束;回合的结束走 onEvent 的 turn.terminal。 */
  startTurn(input: { runId: string; text: string }): void;
  interruptTurn(): void;
  respondToRequest(input: { nativeKey: string; optionId: string }): void;
  onEvent(listener: (event: AdapterEvent) => void): void;
  /**
   * 把会话换到另一个模型,对之后的回合生效;已经是它就什么都不做。agent 拒绝就 reject,会话保持原样。
   * 调用方保证此时没有回合在跑。
   */
  setModel(model: string): Promise<void>;
  /** provider 自己的会话 id;存下来,服务端重启后用它接回原来的对话。 */
  readonly nativeSessionId: string;
  /** 这次是接回了此前的对话(true),还是开了新会话(false)。 */
  readonly resumed: boolean;
  /** 底层进程退出(含主动 close)时调用一次。 */
  onClosed(listener: () => void): void;
  close(): Promise<void>;
}

/** 让 agent 反向调用的 MCP 服务(HTTP)。provider 不支持就忽略。 */
export interface McpServerConfig {
  readonly name: string;
  readonly url: string;
  readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

/** agent 声明的一个可选模型。`id` 原样回传给 agent,不解释。 */
export interface ModelInfo {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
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
  /**
   * 要接给 agent 的 MCP 服务。是个函数:每次调用都会签发新的令牌,所以适配器只在
   * agent 声明支持、确实要传的时候才调用它,不白白签发用不上的凭据。
   */
  readonly mcpServers?: () => ReadonlyArray<McpServerConfig>;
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
}

export interface ProviderAdapter {
  /** 存会话 id 时的命名空间:换了 provider,旧 id 不会被拿去用。 */
  readonly id: string;
  readonly capabilities: ProviderCapabilities;
  openSession(input: OpenSessionInput): Promise<ProviderSession>;
  /** 开一个临时会话读出 agent 的模型列表再关掉。会 spawn 进程,只在用户打开模型选择时才调。 */
  listModels(input: { readonly cwd: string }): Promise<ModelCatalog>;
  /** 检查 agent 能不能起来、版本和登录状态(会 spawn 进程)。起不来就 reject,message 给人看。 */
  inspect(input: InspectInput): Promise<ProviderInspection>;
}
