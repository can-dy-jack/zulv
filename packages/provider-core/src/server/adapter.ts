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
  /** 底层进程退出(含主动 close)时调用一次。 */
  onClosed(listener: () => void): void;
  close(): Promise<void>;
}

export interface ProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  openSession(input: { threadId: string; cwd: string }): Promise<ProviderSession>;
}
