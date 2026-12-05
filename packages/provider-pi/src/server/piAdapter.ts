import type {
  AdapterEvent,
  ProviderAdapter,
  ProviderSession,
} from "@zulv/provider-core/server/adapter";
import { PiRpcConnection, type PiRecord, type PiSpawnOptions } from "./rpc.ts";

export interface PiAdapterOptions {
  /** 返回要 spawn 的命令;cwd 是线程的工作目录,sessionId 要原样传给 `pi --session-id`。 */
  readonly spawn: (cwd: string, sessionId: string) => PiSpawnOptions;
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const rec = (value: unknown): PiRecord | undefined =>
  typeof value === "object" && value !== null ? (value as PiRecord) : undefined;

const TOOL_KINDS: Record<string, string> = {
  read: "read",
  write: "edit",
  edit: "edit",
  bash: "execute",
  grep: "search",
  find: "search",
  ls: "search",
};

const MAX_TITLE_CHARS = 120;
const clip = (text: string) =>
  text.length > MAX_TITLE_CHARS ? `${text.slice(0, MAX_TITLE_CHARS)}…` : text;

export const piToolKind = (toolName: string): string => TOOL_KINDS[toolName] ?? "other";

/** 工具调用在时间线里的标题:bash 显示命令首行,读写类显示路径,其余只显示工具名。 */
export function piToolTitle(toolName: string, args: unknown): string {
  const input = rec(args);
  const command = str(input?.["command"]);
  if (toolName === "bash" && command !== undefined) return clip(`bash: ${command.split("\n")[0]}`);
  const path = str(input?.["path"]) ?? str(input?.["file_path"]);
  return path === undefined ? toolName : clip(`${toolName} ${path}`);
}

/** 弹出对话框、等用户回答的扩展 UI 请求;没有人回答 pi 的回合就会一直挂着。 */
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

/**
 * pi 的 RPC 模式没有权限请求:工具由 pi 直接执行。所以这里声明 `approvals: false`,
 * 界面据此如实告知用户,而不是摆出一个假的"可拒绝"。
 */
export function createPiAdapter(options: PiAdapterOptions): ProviderAdapter {
  return {
    id: "pi",
    capabilities: { approvals: false },
    async openSession({ threadId, cwd, resume }) {
      // `pi --session-id` 存在就接回,不存在就用这个 id 新建:所以 id 一直用同一个
      const sessionId = resume ?? `zulv-${threadId}`;
      const connection = new PiRpcConnection(options.spawn(cwd, sessionId));
      try {
        const state = await connection.request({ type: "get_state" });
        const messages = (state as { messageCount?: unknown } | null)?.messageCount;
        return new PiSession(connection, sessionId, typeof messages === "number" && messages > 0);
      } catch (error) {
        connection.close();
        throw error;
      }
    },
  };
}

type Terminal = "completed" | "interrupted" | "failed";

class PiSession implements ProviderSession {
  private eventListener: (event: AdapterEvent) => void = () => {};
  private closedListeners: Array<() => void> = [];
  private closedFired = false;
  private readonly exited: Promise<void>;
  private readonly connection: PiRpcConnection;

  private runId: string | null = null;
  private segment = 0;
  private stopRequested = false;
  /** 当前 assistant 消息里 contentIndex → 本回合内唯一的 nativeKey。 */
  private blocks = new Map<number, string>();
  private readonly tools = new Map<string, { title: string; kind: string }>();
  private lastStop: { reason: string | undefined; error: string | undefined } = {
    reason: undefined,
    error: undefined,
  };

  readonly nativeSessionId: string;
  readonly resumed: boolean;

  constructor(connection: PiRpcConnection, sessionId: string, resumed: boolean) {
    this.connection = connection;
    this.nativeSessionId = sessionId;
    this.resumed = resumed;
    this.exited = new Promise((resolve) => {
      connection.onExit(() => {
        this.finishTurn("failed", "Agent process exited.");
        this.fireClosed();
        resolve();
      });
    });
    connection.onEvent((record) => this.handleEvent(record));
  }

  onEvent(listener: (event: AdapterEvent) => void): void {
    this.eventListener = listener;
  }

  onClosed(listener: () => void): void {
    if (this.closedFired) listener();
    else this.closedListeners.push(listener);
  }

  startTurn(input: { runId: string; text: string }): void {
    this.runId = input.runId;
    this.segment = 0;
    this.stopRequested = false;
    this.blocks.clear();
    this.tools.clear();
    this.lastStop = { reason: undefined, error: undefined };
    this.connection.request({ type: "prompt", message: input.text }).catch((error: unknown) => {
      this.finishTurn("failed", error instanceof Error ? error.message : String(error));
    });
  }

  interruptTurn(): void {
    if (this.runId === null) return;
    this.stopRequested = true;
    this.connection.request({ type: "abort" }).catch(() => {
      // 进程已退出:turn.terminal 会由 onExit 补发
    });
  }

  respondToRequest(): void {
    throw new Error("This provider does not request approvals.");
  }

  async close(): Promise<void> {
    this.finishTurn("interrupted", null);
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

  private finishTurn(status: Terminal, error: string | null): void {
    const runId = this.runId;
    if (runId === null) return;
    this.runId = null;
    const interrupted = status === "failed" && this.stopRequested;
    this.emit({
      type: "turn.terminal",
      runId,
      status: interrupted ? "interrupted" : status,
      error: interrupted ? null : error,
    });
  }

  private handleEvent(record: PiRecord): void {
    switch (record["type"]) {
      case "message_start":
        if (rec(record["message"])?.["role"] === "assistant") this.blocks.clear();
        return;
      case "message_update":
        return this.handleMessageUpdate(rec(record["assistantMessageEvent"]));
      case "message_end": {
        const message = rec(record["message"]);
        if (message?.["role"] === "assistant")
          this.lastStop = {
            reason: str(message["stopReason"]),
            error: str(message["errorMessage"]),
          };
        return;
      }
      case "tool_execution_start":
        return this.handleTool(record, "running");
      case "tool_execution_end":
        return this.handleTool(record, record["isError"] === true ? "failed" : "completed");
      case "agent_settled":
        // 自动重试/压缩会让 agent_end 之后还有新一轮;agent_settled 才是回合真正结束
        return this.settle(record["aborted"] === true);
      case "extension_ui_request": {
        const method = str(record["method"]);
        const id = str(record["id"]);
        if (id !== undefined && method !== undefined && DIALOG_METHODS.has(method))
          this.respondCancelled(id);
        return;
      }
      default:
        return;
    }
  }

  private settle(aborted: boolean): void {
    if (aborted || this.lastStop.reason === "aborted") return this.finishTurn("interrupted", null);
    if (this.lastStop.reason === "error")
      return this.finishTurn("failed", this.lastStop.error ?? "pi reported a model error.");
    this.finishTurn("completed", null);
  }

  private respondCancelled(id: string): void {
    try {
      this.connection.send({ type: "extension_ui_response", id, cancelled: true });
    } catch {
      // 连接已关闭
    }
  }

  private handleMessageUpdate(update: PiRecord | undefined): void {
    const runId = this.runId;
    if (runId === null || update === undefined) return;
    const type = str(update["type"]);
    const index = num(update["contentIndex"]) ?? 0;
    const kind = type?.startsWith("thinking") ? "r" : "a";
    switch (type) {
      case "text_start":
      case "thinking_start":
        this.segment += 1;
        this.blocks.set(index, `${kind}:${this.segment}`);
        return;
      case "text_delta":
      case "thinking_delta": {
        const text = str(update["delta"]);
        if (text === undefined) return;
        let key = this.blocks.get(index);
        if (key === undefined) {
          this.segment += 1;
          key = `${kind}:${this.segment}`;
          this.blocks.set(index, key);
        }
        this.emit({
          type: "item.delta",
          runId,
          nativeKey: key,
          itemType: kind === "a" ? "assistant_message" : "reasoning",
          text,
        });
        return;
      }
      default:
        return;
    }
  }

  private handleTool(record: PiRecord, status: "running" | "completed" | "failed"): void {
    const runId = this.runId;
    const id = str(record["toolCallId"]);
    if (runId === null || id === undefined) return;
    let tool = this.tools.get(id);
    if (tool === undefined) {
      const name = str(record["toolName"]) ?? "tool";
      tool = { title: piToolTitle(name, record["args"]), kind: piToolKind(name) };
      this.tools.set(id, tool);
    }
    this.emit({
      type: "item.updated",
      runId,
      nativeKey: `t:${id}`,
      item: {
        type: "tool_call",
        status,
        text: tool.title,
        tool: { kind: tool.kind, nativeId: id },
      },
    });
  }
}
