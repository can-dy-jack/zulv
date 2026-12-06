import {
  AcpConnection,
  type AcpConnectionStreams,
  type AcpSpawnOptions,
} from "@zulv/provider-acp/server/connection";
import type {
  AdapterEvent,
  ModelCatalog,
  ModelInfo,
  ProviderAdapter,
  ProviderInspection,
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
  readonly agentInfo?: { readonly name?: string; readonly version?: string } | null;
  readonly authMethods?: ReadonlyArray<{ readonly name?: string }> | null;
  readonly agentCapabilities?: {
    readonly loadSession?: boolean;
    readonly mcpCapabilities?: { readonly http?: boolean };
    readonly sessionCapabilities?: {
      readonly resume?: unknown;
      readonly delete?: unknown;
      readonly close?: unknown;
    };
  };
}

interface SelectChoice {
  readonly value: string;
  readonly name?: string;
  readonly description?: string | null;
}

interface ConfigOption {
  readonly id?: string;
  readonly category?: string | null;
  readonly type?: string;
  readonly currentValue?: unknown;
  readonly options?: ReadonlyArray<
    SelectChoice | { readonly options?: ReadonlyArray<SelectChoice> }
  >;
}

/** `session/new`、`session/load`、`session/resume` 的响应里和选模型有关的部分。 */
interface SessionSetup {
  readonly configOptions?: ReadonlyArray<ConfigOption> | null;
  readonly models?: {
    readonly currentModelId?: string;
    readonly availableModels?: ReadonlyArray<{
      readonly modelId: string;
      readonly name?: string;
      readonly description?: string | null;
    }>;
  } | null;
}

const MAX_MODELS = 512;
const LIST_MODELS_TIMEOUT_MS = 20_000;
const INSPECT_TIMEOUT_MS = 15_000;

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

const flattenChoices = (option: ConfigOption): SelectChoice[] =>
  (option.options ?? []).flatMap((entry) => ("value" in entry ? [entry] : (entry.options ?? [])));

const modelInfo = (
  id: string,
  name: string | undefined,
  description: string | null | undefined,
) => {
  const info: ModelInfo = { id, name: name?.trim() || id };
  return description?.trim() ? { ...info, description: description.trim() } : info;
};

/** 读出 agent 声明的模型:优先 `configOptions` 里的 model 选项,否则用旧的 `models` 状态。 */
export function acpModelCatalog(setup: SessionSetup | null | undefined): ModelCatalog {
  const option = modelOptionOf(setup);
  const candidates: ModelInfo[] =
    option !== undefined
      ? flattenChoices(option).map((c) => modelInfo(c.value, c.name, c.description))
      : (setup?.models?.availableModels ?? []).map((m) =>
          modelInfo(m.modelId, m.name, m.description),
        );
  const seen = new Set<string>();
  const models = candidates
    .filter((m) => m.id !== "" && !seen.has(m.id) && seen.add(m.id))
    .slice(0, MAX_MODELS);
  const current =
    option !== undefined
      ? typeof option.currentValue === "string"
        ? option.currentValue
        : null
      : (setup?.models?.currentModelId ?? null);
  return { models, currentId: current };
}

const hasModelInfo = (setup: SessionSetup | null | undefined): boolean =>
  modelOptionOf(setup) !== undefined || (setup?.models?.availableModels?.length ?? 0) > 0;

/** 把会话切到指定模型:有 model 配置项就改它,否则用旧的 `session/set_model`。agent 不认识会报错,由调用方处理。 */
async function switchModel(
  connection: AcpConnection,
  sessionId: string,
  configId: string | undefined,
  model: string,
): Promise<void> {
  if (configId !== undefined)
    await connection.request("session/set_config_option", { sessionId, configId, value: model });
  else await connection.request("session/set_model", { sessionId, modelId: model });
}

async function initialize(connection: AcpConnection): Promise<InitializeResult | null> {
  return connection.request<InitializeResult | null>("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
  });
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
): Promise<Resumed | null> {
  const capabilities = init?.agentCapabilities;
  const method =
    capabilities?.sessionCapabilities?.resume !== undefined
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
    });
    return { setup };
  } catch {
    return null;
  }
}

/**
 * 会话建好后切到线程选的模型。接回的会话不一定还停在当初选的模型;agent 没说它当前是哪个,
 * 就当作不是,总会切一次(切到同一个模型对 agent 无害)。
 */
async function withModel(
  connection: AcpConnection,
  sessionId: string,
  resumed: boolean,
  setup: SessionSetup | null,
  model: string | undefined,
  discard?: () => Promise<void>,
): Promise<AcpSession> {
  const configId = modelOptionOf(setup)?.id;
  let current = hasModelInfo(setup) ? acpModelCatalog(setup).currentId : null;
  if (model !== undefined && model !== current) {
    await switchModel(connection, sessionId, configId, model);
    current = model;
  }
  return new AcpSession(connection, sessionId, resumed, configId, current, discard);
}

export function createAcpAdapter(options: AcpAdapterOptions): ProviderAdapter {
  return {
    id: "acp",
    capabilities: { approvals: true },
    async openSession({ cwd, resume, mcpServers, model, ephemeral, pickModel }) {
      const connection = new AcpConnection(options.connect(cwd));
      try {
        const init = await initialize(connection);
        // agent 声明支持 HTTP 的 MCP 才传;否则忽略(不能假装它能用)。一次性会话不接 MCP
        const mcp =
          ephemeral !== true &&
          init?.agentCapabilities?.mcpCapabilities?.http === true &&
          mcpServers !== undefined
            ? mcpServers().map((server) => ({
                type: "http",
                ...server,
                headers: [...server.headers],
              }))
            : [];
        const resumed =
          resume === undefined || ephemeral === true
            ? null
            : await tryResume(connection, init, resume, cwd, mcp);
        if (resume !== undefined && resumed !== null)
          return await withModel(connection, resume, true, resumed.setup, model);
        const created = await connection.request<SessionSetup & { sessionId: string }>(
          "session/new",
          { cwd, mcpServers: mcp },
        );
        return await withModel(
          connection,
          created.sessionId,
          false,
          created,
          model ?? pickModel?.(acpModelCatalog(created)),
          ephemeral === true
            ? () => discardSession(connection, init, created.sessionId)
            : undefined,
        );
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
    async inspect({ cwd, deep }): Promise<ProviderInspection> {
      const connection = new AcpConnection(options.connect(cwd));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        connection.close();
      }, INSPECT_TIMEOUT_MS);
      try {
        const init = await initialize(connection);
        const version = init?.agentInfo?.version?.trim() || null;
        if (!deep) return { version, auth: "unknown" };
        try {
          const created = await connection.request<{ sessionId: string }>("session/new", {
            cwd,
            mcpServers: [],
          });
          await discardSession(connection, init, created.sessionId);
          return { version, auth: "authenticated" };
        } catch (error) {
          if (timedOut || !isAuthError(error)) throw error;
          const methods = (init?.authMethods ?? []).flatMap((method) =>
            method.name?.trim() ? [method.name.trim()] : [],
          );
          return {
            version,
            auth: "unauthenticated",
            message:
              methods.length === 0
                ? "The agent is not signed in."
                : `The agent is not signed in (${methods.join(", ")}).`,
          };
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
  private segment = 0;
  private lastChunk: "a" | "r" | "t" | null = null;
  private readonly tools = new Map<string, ToolState>();
  private readonly permissions = new Map<string, (result: unknown) => void>();
  private stopRequested = false;

  private readonly connection: AcpConnection;
  private readonly sessionId: string;

  readonly nativeSessionId: string;
  readonly resumed: boolean;
  private readonly modelConfigId: string | undefined;
  private readonly discard: (() => Promise<void>) | undefined;
  private currentModel: string | null;

  constructor(
    connection: AcpConnection,
    sessionId: string,
    resumed: boolean,
    modelConfigId: string | undefined,
    currentModel: string | null,
    discard?: () => Promise<void>,
  ) {
    this.connection = connection;
    this.discard = discard;
    this.modelConfigId = modelConfigId;
    this.currentModel = currentModel;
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

  async setModel(model: string): Promise<void> {
    if (model === this.currentModel) return;
    await switchModel(this.connection, this.sessionId, this.modelConfigId, model);
    this.currentModel = model;
  }

  respondToRequest(input: { nativeKey: string; optionId: string }): void {
    const reply = this.permissions.get(input.nativeKey);
    if (reply === undefined) throw new Error("No such pending request.");
    this.permissions.delete(input.nativeKey);
    reply({ outcome: { outcome: "selected", optionId: input.optionId } });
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
