import {
  AcpConnection,
  type AcpConnectionStreams,
  type AcpSpawnOptions,
} from "@zulv/provider-acp/server/connection";
import type {
  AdapterEvent,
  ProviderAdapter,
  ProviderSession,
} from "@zulv/provider-core/server/adapter";

export interface AcpAdapterOptions {
  /** 返回要 spawn 的命令(或现成的流,测试回放用);cwd 是线程的工作目录。 */
  readonly connect: (cwd: string) => AcpSpawnOptions | AcpConnectionStreams;
}

type ToolStatus = "running" | "completed" | "failed";

interface ToolState {
  title: string;
  kind: string;
  status: ToolStatus;
}

interface SessionUpdate {
  readonly sessionUpdate?: string;
  readonly content?: { readonly type?: string; readonly text?: string };
  readonly toolCallId?: string;
  readonly title?: string | null;
  readonly kind?: string | null;
  readonly status?: string | null;
}

interface PermissionParams {
  readonly toolCall?: { readonly toolCallId?: string; readonly title?: string | null };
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
  readonly agentCapabilities?: {
    readonly loadSession?: boolean;
    readonly mcpCapabilities?: { readonly http?: boolean };
    readonly sessionCapabilities?: { readonly resume?: unknown };
  };
}

/**
 * 接回旧会话:agent 声明了 `session/resume` 就用它(不回放历史),否则用 `session/load`。
 * `session/load` 会先把历史当作 session/update 通知回放;这时还没有回合,通知会被忽略。
 * 失败(agent 不认识这个会话、或不支持)就返回 false,由调用方开新会话。
 */
async function tryResume(
  connection: AcpConnection,
  init: InitializeResult | null,
  sessionId: string,
  cwd: string,
  mcpServers: ReadonlyArray<unknown>,
): Promise<boolean> {
  const capabilities = init?.agentCapabilities;
  const method =
    capabilities?.sessionCapabilities?.resume !== undefined
      ? "session/resume"
      : capabilities?.loadSession === true
        ? "session/load"
        : null;
  if (method === null) return false;
  try {
    await connection.request(method, { sessionId, cwd, mcpServers });
    return true;
  } catch {
    return false;
  }
}

export function createAcpAdapter(options: AcpAdapterOptions): ProviderAdapter {
  return {
    id: "acp",
    capabilities: { approvals: true },
    async openSession({ cwd, resume, mcpServers }) {
      const connection = new AcpConnection(options.connect(cwd));
      try {
        const init = await connection.request<InitializeResult | null>("initialize", {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
        });
        // agent 声明支持 HTTP 的 MCP 才传;否则忽略(不能假装它能用)
        const mcp =
          init?.agentCapabilities?.mcpCapabilities?.http === true && mcpServers !== undefined
            ? mcpServers().map((server) => ({
                type: "http",
                ...server,
                headers: [...server.headers],
              }))
            : [];
        if (resume !== undefined && (await tryResume(connection, init, resume, cwd, mcp)))
          return new AcpSession(connection, resume, true);
        const created = await connection.request<{ sessionId: string }>("session/new", {
          cwd,
          mcpServers: mcp,
        });
        return new AcpSession(connection, created.sessionId, false);
      } catch (error) {
        connection.close();
        throw error;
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
  private segment = 0;
  private lastChunk: "a" | "r" | "t" | null = null;
  private readonly tools = new Map<string, ToolState>();
  private readonly permissions = new Map<string, (result: unknown) => void>();
  private stopRequested = false;

  private readonly connection: AcpConnection;
  private readonly sessionId: string;

  readonly nativeSessionId: string;
  readonly resumed: boolean;

  constructor(connection: AcpConnection, sessionId: string, resumed: boolean) {
    this.connection = connection;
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
    connection.onNotification((message) => {
      if (message.method !== "session/update") return;
      const update = (message.params as { update?: SessionUpdate } | undefined)?.update;
      if (update !== undefined) this.handleUpdate(update);
    });
    connection.onRequest((message, reply) => {
      if (message.method !== "session/request_permission")
        throw new Error(`Unsupported client method: ${message.method}`);
      this.openPermission(String(message.id), message.params as PermissionParams, reply);
    });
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
    this.lastChunk = null;
    this.stopRequested = false;
    this.tools.clear();
    this.connection
      .request<{ stopReason?: string }>("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text: input.text }],
      })
      .then(
        (result) => {
          switch (result.stopReason) {
            case "cancelled":
              return this.finishTurn("interrupted", null);
            case "refusal":
              return this.finishTurn("failed", "The agent refused the request.");
            default:
              // end_turn、max_tokens、max_turn_requests
              return this.finishTurn("completed", null);
          }
        },
        (error: unknown) =>
          this.finishTurn("failed", error instanceof Error ? error.message : String(error)),
      );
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

  respondToRequest(input: { nativeKey: string; optionId: string }): void {
    const reply = this.permissions.get(input.nativeKey);
    if (reply === undefined) throw new Error("No such pending request.");
    this.permissions.delete(input.nativeKey);
    reply({ outcome: { outcome: "selected", optionId: input.optionId } });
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

  /** 每条到达终态的路径都走这里:先把未回答的权限请求用 cancelled 回掉,再发 turn.terminal。 */
  private finishTurn(status: "completed" | "interrupted" | "failed", error: string | null): void {
    const runId = this.runId;
    if (runId === null) return;
    this.runId = null;
    this.cancelPermissions();
    this.emit({
      type: "turn.terminal",
      runId,
      status: status === "failed" && this.stopRequested ? "interrupted" : status,
      error: status === "failed" && this.stopRequested ? null : error,
    });
  }

  private cancelPermissions(): void {
    for (const reply of this.permissions.values()) {
      try {
        reply({ outcome: { outcome: "cancelled" } });
      } catch {
        // 连接已断开
      }
    }
    this.permissions.clear();
  }

  private handleUpdate(update: SessionUpdate): void {
    const runId = this.runId;
    if (runId === null) return;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        if (update.content?.type !== "text" || typeof update.content.text !== "string") return;
        const kind = update.sessionUpdate === "agent_message_chunk" ? "a" : "r";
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
      case "tool_call_update": {
        const id = update.toolCallId;
        if (id === undefined) return;
        this.lastChunk = "t";
        const known = this.tools.get(id);
        const next: ToolState = {
          title: update.title ?? known?.title ?? "Tool call",
          kind: update.kind ?? known?.kind ?? "other",
          status: toolStatus(update.status) ?? known?.status ?? "running",
        };
        this.tools.set(id, next);
        this.emit({
          type: "item.updated",
          runId,
          nativeKey: `t:${id}`,
          item: {
            type: "tool_call",
            status: next.status,
            text: next.title,
            tool: { kind: next.kind, nativeId: id },
          },
        });
        return;
      }
      default:
        console.debug(`ignored session update: ${update.sessionUpdate ?? "(none)"}`);
    }
  }

  private openPermission(
    rpcId: string,
    params: PermissionParams,
    reply: (result: unknown) => void,
  ): void {
    const runId = this.runId;
    if (runId === null) return reply({ outcome: { outcome: "cancelled" } });
    const nativeKey = `p:${rpcId}`;
    this.permissions.set(nativeKey, reply);
    const toolId = params.toolCall?.toolCallId;
    this.emit({
      type: "request.opened",
      runId,
      nativeKey,
      title:
        params.toolCall?.title ??
        (toolId === undefined ? undefined : this.tools.get(toolId)?.title) ??
        "Permission request",
      options: params.options ?? [],
    });
  }
}
