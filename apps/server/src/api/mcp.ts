import type { Scope } from "@zulv/contracts";
import type { RemoteMcpServerConfig } from "@zulv/provider-core/server/adapter";
import * as Schema from "effect/Schema";
import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AgentRegistry } from "../agents/agents.ts";
import type { CheckpointService } from "../orchestration/executors.ts";
import type { Db } from "../persistence/db.ts";
import { getThread, loadProjection, loadShell } from "../orchestration/projection.ts";
import { listProjects } from "../workspace/projects.ts";
import { CommandRejected, type Sink } from "../orchestration/sink.ts";
import { browserTools, type BrowserToolDeps } from "../browser/browserTools.ts";
import { skillTools, type SkillToolDeps } from "../plugins/skillTool.ts";
import { decodeArgs, ToolContent, ToolError, type McpPrincipal, type Tool } from "./mcpTool.ts";

/**
 * 让 agent 反向调用 ADE 的能力:一个无状态的 MCP 服务(Streamable HTTP,POST /mcp,JSON 响应)。
 * 没有用 SDK,只实现 initialize / ping / tools/list / tools/call。
 *
 * 权限沿用登录的权限范围。给 agent 的令牌是进程内、按线程签发的,只有 `read`,
 * 而且只能看自己所在项目;`write` 的工具(新建线程、发消息)只给显式配对出来的外部客户端。
 */

export type { McpPrincipal } from "./mcpTool.ts";

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_TEXT = 2000;

const clip = (text: string, max = MAX_TEXT) =>
  text.length > max ? `${text.slice(0, max)}…(truncated)` : text;

export interface McpDeps {
  readonly db: Db;
  readonly sink: Sink;
  readonly agents: AgentRegistry;
  readonly checkpoints: CheckpointService & {
    getTurnDiff(input: {
      threadId: string;
      runId: string;
    }): Promise<{ patch: string; truncated: boolean }>;
  };
  /** 内置浏览器(agent 控制浏览器的 `browser_*` 工具);不给就没有这些工具。 */
  readonly browser?: BrowserToolDeps;
  /** 插件带的技能(`skill` 工具);不给就没有这个工具。 */
  readonly skills?: SkillToolDeps;
}

export function createMcp(deps: McpDeps) {
  const { db, sink, agents, checkpoints } = deps;
  /** token → 它属于哪个线程(进程内,不落库;会话关闭、线程删除或服务端重启就失效)。 */
  const agentTokens = new Map<string, { threadId: string; projectId: string }>();
  let baseUrl: string | null = null;

  const decode = decodeArgs;

  const inProject = (principal: McpPrincipal, projectId: string) =>
    principal.projectId === undefined || principal.projectId === projectId;

  const requireThread = (principal: McpPrincipal, threadId: string) => {
    const thread = getThread(db, threadId);
    // 对限定了项目的令牌,别的项目的线程等同于不存在
    if (thread === null || !inProject(principal, thread.projectId))
      throw new ToolError("Unknown thread.");
    return thread;
  };

  const ThreadArgs = Schema.Struct({
    threadId: Schema.String,
    lastItems: Schema.optionalKey(Schema.Number),
  });
  const DiffArgs = Schema.Struct({ threadId: Schema.String, runId: Schema.String });
  const ListThreadsArgs = Schema.Struct({ projectId: Schema.optionalKey(Schema.String) });
  const CreateThreadArgs = Schema.Struct({
    projectId: Schema.String,
    title: Schema.optionalKey(Schema.String),
    worktree: Schema.optionalKey(Schema.Boolean),
    baseBranch: Schema.optionalKey(Schema.String),
    branchName: Schema.optionalKey(Schema.String),
    agentId: Schema.optionalKey(Schema.String),
    modelId: Schema.optionalKey(Schema.String),
    thinkingLevel: Schema.optionalKey(Schema.String),
    contextWindow: Schema.optionalKey(Schema.Number),
    ultracode: Schema.optionalKey(Schema.Boolean),
    speed: Schema.optionalKey(Schema.String),
    planMode: Schema.optionalKey(Schema.Boolean),
  });
  const SetSpeedArgs = Schema.Struct({
    threadId: Schema.String,
    speed: Schema.NullOr(Schema.String),
  });
  const SetPlanModeArgs = Schema.Struct({ threadId: Schema.String, planMode: Schema.Boolean });
  const SetUltracodeArgs = Schema.Struct({ threadId: Schema.String, ultracode: Schema.Boolean });
  const SetContextWindowArgs = Schema.Struct({
    threadId: Schema.String,
    contextWindow: Schema.NullOr(Schema.Number),
  });
  const CompactArgs = Schema.Struct({
    threadId: Schema.String,
    instructions: Schema.optionalKey(Schema.String),
  });
  const SetAgentArgs = Schema.Struct({
    threadId: Schema.String,
    agentId: Schema.String,
    modelId: Schema.optionalKey(Schema.String),
  });
  const SetModelArgs = Schema.Struct({ threadId: Schema.String, modelId: Schema.String });
  const SetThinkingLevelArgs = Schema.Struct({
    threadId: Schema.String,
    thinkingLevel: Schema.NullOr(Schema.String),
  });
  const SendArgs = Schema.Struct({
    threadId: Schema.String,
    text: Schema.String,
    steer: Schema.optionalKey(Schema.Boolean),
  });

  const tools: ReadonlyArray<Tool> = [
    {
      name: "list_projects",
      description:
        "List the projects zulv knows about (id, name, root path, whether it is a git repository).",
      scope: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      run: (_args, principal) => listProjects(db).filter((p) => inProject(principal, p.id)),
    },
    {
      name: "list_agents",
      description:
        "List the agents a thread can run on (id, name, kind, whether the command is installed, whether it is turned on in settings, capabilities, the models the user has enabled and favorited, each with what is known about it: context window, max output, input/output modalities, and the thinking levels it offers; estimated=true means some of that came from the model database rather than the agent) and the server's default agent id. Agents that are turned off cannot be used.",
      scope: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      run: () => agents.list(),
    },
    {
      name: "list_threads",
      description:
        "List threads with the status of their latest run. Optionally only the threads of one project.",
      scope: "read",
      inputSchema: {
        type: "object",
        properties: { projectId: { type: "string", description: "Only threads of this project." } },
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { projectId } = decode(ListThreadsArgs, args);
        return loadShell(db)
          .threads.filter(
            (t) =>
              inProject(principal, t.thread.projectId) &&
              (projectId === undefined || t.thread.projectId === projectId),
          )
          .map((t) => ({
            id: t.thread.id,
            projectId: t.thread.projectId,
            title: t.thread.title,
            cwd: t.thread.cwd,
            branch: t.thread.worktree?.branch ?? null,
            latestRun:
              t.latestRun === null ? null : { id: t.latestRun.id, status: t.latestRun.status },
          }));
      },
    },
    {
      name: "get_thread",
      description:
        "Read a thread: its runs, any pending approval requests, and the most recent timeline items (long texts are truncated).",
      scope: "read",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string" },
          lastItems: {
            type: "number",
            description: "How many recent timeline items to include (default 20, max 100).",
          },
        },
        required: ["threadId"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, lastItems = 20 } = decode(ThreadArgs, args);
        requireThread(principal, threadId);
        const projection = loadProjection(db, threadId)!;
        const count = Math.min(Math.max(1, Math.floor(lastItems)), 100);
        return {
          thread: {
            id: projection.thread.id,
            title: projection.thread.title,
            cwd: projection.thread.cwd,
            branch: projection.thread.worktree?.branch ?? null,
            contextWindow: projection.thread.contextWindow ?? null,
            // Ultracode:null = 没选过(不去动 agent 自己的设置)
            ultracode: projection.thread.ultracode ?? null,
            // 速度档:null = 没选过(不去动 agent 自己的设置)
            speed: projection.thread.speed ?? null,
            planMode: projection.thread.planMode === true,
            // 当前会话的上下文用量(agent 上报,或 estimated 为 true 时是估算);不知道是 null
            context:
              projection.thread.context === undefined
                ? null
                : {
                    used: projection.thread.context.used,
                    size: projection.thread.context.size,
                    estimated: projection.thread.context.estimated === true,
                    cost: projection.thread.context.cost ?? null,
                  },
          },
          runs: projection.runs.map((r) => ({
            id: r.id,
            ordinal: r.ordinal,
            status: r.status,
            error: r.error,
            ...(r.kind === undefined ? {} : { kind: r.kind }),
            ...(r.queuedText === undefined ? {} : { queuedText: clip(r.queuedText, 500) }),
            ...(r.steerable === true ? { steerable: true } : {}),
            ...(r.steering === true ? { steering: true } : {}),
            ...(r.steeredInto === undefined ? {} : { steeredInto: r.steeredInto }),
          })),
          pendingRequests: projection.runtimeRequests
            .filter((r) => r.status === "pending")
            .map((r) => ({
              id: r.id,
              title: r.title,
              options: r.options.map((o) => o.name),
              ...(r.questions === undefined
                ? {}
                : { questions: r.questions.map((q) => clip(q.prompt ?? q.header ?? q.key, 300)) }),
              ...(r.plan === undefined ? {} : { plan: clip(r.plan, 4000) }),
            })),
          items: projection.turnItems.slice(-count).map((i) => ({
            type: i.type,
            status: i.status,
            text: clip(i.text),
          })),
          checkpoints: projection.checkpoints.map((c) => ({ runId: c.runId, files: c.files })),
        };
      },
    },
    {
      name: "get_turn_diff",
      description:
        "The unified diff of what one run changed in the working tree (needs a checkpoint; git projects only).",
      scope: "read",
      inputSchema: {
        type: "object",
        properties: { threadId: { type: "string" }, runId: { type: "string" } },
        required: ["threadId", "runId"],
        additionalProperties: false,
      },
      run: async (args, principal) => {
        const input = decode(DiffArgs, args);
        requireThread(principal, input.threadId);
        try {
          return await checkpoints.getTurnDiff(input);
        } catch (error) {
          throw new ToolError(error instanceof Error ? error.message : "No diff.");
        }
      },
    },
    {
      name: "create_thread",
      description:
        "Create a new thread in a project, optionally in its own git worktree. Returns the thread id; use send_message to give it work. When worktree is omitted the thread works in the project directory (the project's default mode only applies to the UI).",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          title: { type: "string" },
          worktree: {
            type: "boolean",
            description: "Work in a dedicated git worktree (git projects only).",
          },
          baseBranch: {
            type: "string",
            description:
              "With worktree: the branch to cut the worktree from, and the branch it merges back into (a local branch or a remote one such as origin/main). Omit to cut from the project's current HEAD.",
          },
          branchName: {
            type: "string",
            description:
              "With worktree: the name of the new branch (must not exist yet). Omit for zulv/<thread id>.",
          },
          agentId: {
            type: "string",
            description:
              "Agent to run the thread on (see list_agents). Omit to use the server's default; switch later with set_thread_agent.",
          },
          modelId: {
            type: "string",
            description:
              "Model id as the agent reports it (list_agents shows the ones the user has enabled). Omit to use the agent's own default; switch later with set_thread_model.",
          },
          thinkingLevel: {
            type: "string",
            description:
              "Thinking level id from the model's thinkingLevels in list_agents. Omit to use the agent's own default; switch later with set_thread_thinking_level.",
          },
          contextWindow: {
            type: "number",
            description:
              "Context size in tokens, one of the model's contextWindows in list_agents. Omit to use the agent's own default; switch later with set_thread_context_window.",
          },
          ultracode: {
            type: "boolean",
            description:
              "Start with Ultracode on (Claude Code orchestrates sub-tasks on its own; uses much more quota). Only models whose capabilities.ultracode is true in list_agents support it. Omit to leave the agent's own setting alone; switch later with set_thread_ultracode.",
          },
          speed: {
            type: "string",
            description:
              "Speed id from the model's capabilities.speeds in list_agents (Codex: Standard / Fast / Ultrafast; faster uses more quota). Omit to leave the agent's own setting alone; switch later with set_thread_speed.",
          },
          planMode: {
            type: "boolean",
            description:
              'Start in plan mode: the agent researches and proposes a plan, and waits for approval before changing anything. Only agents whose capabilities.planMode is not "none" support it; switch later with set_thread_plan_mode.',
          },
        },
        required: ["projectId"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const input = decode(CreateThreadArgs, args);
        if (!inProject(principal, input.projectId)) throw new ToolError("Unknown project.");
        const threadId = randomUUID();
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "thread.create",
            commandId: randomUUID(),
            threadId,
            projectId: input.projectId,
            title: input.title?.trim() || "MCP thread",
            ...(input.title?.trim() ? { titleRenamed: true } : {}),
            ...(input.worktree === true ? { worktree: true } : {}),
            ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
            ...(input.branchName === undefined ? {} : { branchName: input.branchName }),
            ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
            ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
            ...(input.thinkingLevel === undefined ? {} : { thinkingLevel: input.thinkingLevel }),
            ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
            ...(input.ultracode === undefined ? {} : { ultracode: input.ultracode }),
            ...(input.speed === undefined ? {} : { speed: input.speed }),
            ...(input.planMode === true ? { planMode: true } : {}),
          }),
        );
        return { threadId };
      },
    },
    {
      name: "set_thread_agent",
      description:
        "Switch the agent a thread runs on (see list_agents). Refused when the agent is turned off. A run in progress is not affected; from the next run on, it starts a fresh session on the new agent and hands it the earlier conversation as context; the model goes back to the new agent's default unless modelId is given.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string" },
          agentId: { type: "string" },
          modelId: { type: "string" },
        },
        required: ["threadId", "agentId"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const input = decode(SetAgentArgs, args);
        requireThread(principal, input.threadId);
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "thread.setAgent",
            commandId: randomUUID(),
            threadId: input.threadId,
            agentId: input.agentId,
            ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
          }),
        );
        return { threadId: input.threadId, agentId: input.agentId };
      },
    },
    {
      name: "set_thread_model",
      description:
        "Switch the model a thread uses. Takes effect from the thread's next run (a run in progress is not affected). The model id is whatever the agent reports; the agent refuses unknown ones when the run starts.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: { threadId: { type: "string" }, modelId: { type: "string" } },
        required: ["threadId", "modelId"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, modelId } = decode(SetModelArgs, args);
        requireThread(principal, threadId);
        dispatchOrThrow(() =>
          sink.dispatch({ type: "thread.setModel", commandId: randomUUID(), threadId, modelId }),
        );
        return { threadId, modelId: modelId.trim() };
      },
    },
    {
      name: "set_thread_thinking_level",
      description:
        "Switch the thinking (reasoning effort) level a thread uses, or pass null to go back to the agent's default. Takes effect from the thread's next run. Use a level id from the model's thinkingLevels in list_agents; if the model does not offer it the run continues with the agent's own setting.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: { threadId: { type: "string" }, thinkingLevel: { type: ["string", "null"] } },
        required: ["threadId", "thinkingLevel"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, thinkingLevel } = decode(SetThinkingLevelArgs, args);
        requireThread(principal, threadId);
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "thread.setThinkingLevel",
            commandId: randomUUID(),
            threadId,
            thinkingLevel,
          }),
        );
        return { threadId, thinkingLevel: thinkingLevel?.trim() ?? null };
      },
    },
    {
      name: "set_thread_ultracode",
      description:
        "Turn Ultracode on or off for a thread (Claude Code orchestrates sub-tasks on its own; it uses much more quota). It is separate from the thinking level. Takes effect from the thread's next run. Only models whose capabilities.ultracode is true in list_agents support it; on others the run continues with the agent's own setting. Switching the thread to another agent clears the choice.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: { threadId: { type: "string" }, ultracode: { type: "boolean" } },
        required: ["threadId", "ultracode"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, ultracode } = decode(SetUltracodeArgs, args);
        requireThread(principal, threadId);
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "thread.setUltracode",
            commandId: randomUUID(),
            threadId,
            ultracode,
          }),
        );
        return { threadId, ultracode };
      },
    },
    {
      name: "set_thread_speed",
      description:
        "Pick the speed for a thread: an id from the model's capabilities.speeds in list_agents (Codex: Standard / Fast / Ultrafast; faster uses more quota), or null to leave the agent's own setting alone. Takes effect from the thread's next run; on a model without that speed the run continues with the agent's own setting. Switching the thread to another agent clears the choice.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: { threadId: { type: "string" }, speed: { type: ["string", "null"] } },
        required: ["threadId", "speed"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, speed } = decode(SetSpeedArgs, args);
        requireThread(principal, threadId);
        dispatchOrThrow(() =>
          sink.dispatch({ type: "thread.setSpeed", commandId: randomUUID(), threadId, speed }),
        );
        return { threadId, speed };
      },
    },
    {
      name: "set_thread_plan_mode",
      description:
        'Turn plan mode on or off for a thread. In plan mode the agent researches and proposes a plan, then asks for approval (a pending request with a plan) before changing anything; approving it leaves plan mode. Applies to a run in progress right away. Agents whose capabilities.planMode is "none" have no plan mode; the next run turns it back off with a notice.',
      scope: "write",
      inputSchema: {
        type: "object",
        properties: { threadId: { type: "string" }, planMode: { type: "boolean" } },
        required: ["threadId", "planMode"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, planMode } = decode(SetPlanModeArgs, args);
        requireThread(principal, threadId);
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "thread.setPlanMode",
            commandId: randomUUID(),
            threadId,
            planMode,
          }),
        );
        return { threadId, planMode };
      },
    },
    {
      name: "set_thread_context_window",
      description:
        "Switch the context size (in tokens) a thread uses, or pass null to go back to the agent's default. Takes effect from the thread's next run. Use one of the model's contextWindows in list_agents; if the model does not offer it the run continues with the agent's own setting.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: { threadId: { type: "string" }, contextWindow: { type: ["number", "null"] } },
        required: ["threadId", "contextWindow"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, contextWindow } = decode(SetContextWindowArgs, args);
        requireThread(principal, threadId);
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "thread.setContextWindow",
            commandId: randomUUID(),
            threadId,
            contextWindow,
          }),
        );
        return { threadId, contextWindow };
      },
    },
    {
      name: "compact_thread",
      description:
        "Compact a thread's context: the agent summarizes the conversation so far (with its own compaction when it has one; otherwise zulv asks it for a summary and continues in a fresh session from that summary). Queued like a message when the thread is busy. get_thread shows the current context usage.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string" },
          instructions: {
            type: "string",
            description: "What the summary must keep (optional).",
          },
        },
        required: ["threadId"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, instructions } = decode(CompactArgs, args);
        requireThread(principal, threadId);
        const runId = randomUUID();
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "thread.compact",
            commandId: randomUUID(),
            threadId,
            runId,
            itemId: randomUUID(),
            ...(instructions === undefined ? {} : { instructions }),
          }),
        );
        const status = loadProjection(db, threadId)?.runs.find((r) => r.id === runId)?.status;
        return { runId, queued: status === "queued" };
      },
    },
    {
      name: "send_message",
      description:
        "Send a message to a thread. If the thread is busy the message is queued and runs when the current run ends; with steer, zulv also tries to deliver it into the running turn (when the agent supports mid-turn messages) and falls back to the queue if it cannot.",
      scope: "write",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string" },
          text: { type: "string" },
          steer: {
            type: "boolean",
            description:
              "When the thread is busy, deliver the message into the running turn instead of waiting for it to end (agents whose runs have steerable: true). The result's steering is true while delivery is in progress.",
          },
        },
        required: ["threadId", "text"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { threadId, text, steer } = decode(SendArgs, args);
        requireThread(principal, threadId);
        const runId = randomUUID();
        dispatchOrThrow(() =>
          sink.dispatch({
            type: "message.dispatch",
            commandId: randomUUID(),
            threadId,
            runId,
            itemId: randomUUID(),
            text,
            ...(steer === true ? { steer: true } : {}),
          }),
        );
        const run = loadProjection(db, threadId)?.runs.find((r) => r.id === runId);
        return {
          runId,
          queued: run?.status === "queued",
          ...(run?.steering === true ? { steering: true } : {}),
        };
      },
    },
  ];

  function dispatchOrThrow(fn: () => unknown): void {
    try {
      fn();
    } catch (error) {
      if (error instanceof CommandRejected) throw new ToolError(error.message);
      throw error;
    }
  }

  const allTools: ReadonlyArray<Tool> = [
    ...tools,
    ...(deps.browser === undefined ? [] : browserTools(deps.browser)),
    ...(deps.skills === undefined ? [] : skillTools(deps.skills)),
  ];
  const canSee = (tool: Tool, principal: McpPrincipal) =>
    principal.scopes.has(tool.scope) && (tool.visible?.(principal) ?? true);
  const visibleTools = (principal: McpPrincipal) => allTools.filter((t) => canSee(t, principal));

  type Response = {
    jsonrpc: "2.0";
    id: number | string | null;
    result?: unknown;
    error?: { code: number; message: string };
  };
  const rpcError = (id: Response["id"], code: number, message: string): Response => ({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  });

  /** 处理一条 JSON-RPC 消息;通知(没有 id)返回 null。 */
  async function handleMessage(
    message: unknown,
    principal: McpPrincipal,
  ): Promise<Response | null> {
    if (typeof message !== "object" || message === null || Array.isArray(message))
      return rpcError(null, -32600, "Invalid request");
    const { id, method, params } = message as {
      id?: number | string;
      method?: unknown;
      params?: Record<string, unknown>;
    };
    if (typeof method !== "string") return rpcError(id ?? null, -32600, "Invalid request");
    if (id === undefined) return null; // 通知(例如 notifications/initialized)
    switch (method) {
      case "initialize": {
        const requested = params?.["protocolVersion"];
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: SUPPORTED_VERSIONS.includes(String(requested))
              ? requested
              : SUPPORTED_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "zulv", version: "0.0.0" },
            instructions:
              "zulv is a control plane for coding agents. Use these tools to look at other threads and their changes. When the browser_* tools are listed, you can also drive a built-in browser tab in the user's zulv app (open your dev server, read the page with browser_snapshot, click, type, take screenshots). When the skill tool is listed, load a matching skill before starting a task it describes.",
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: visibleTools(principal).map((t) => ({
              name: t.name,
              description:
                typeof t.description === "string" ? t.description : t.description(principal),
              inputSchema: t.inputSchema,
              annotations: { readOnlyHint: t.readOnly ?? t.scope === "read" },
            })),
          },
        };
      case "tools/call": {
        const name = params?.["name"];
        const tool = allTools.find((t) => t.name === name);
        if (tool === undefined || (tool.visible !== undefined && !tool.visible(principal)))
          return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
        // 看不到的工具等同于不存在,但给个明确的原因
        if (!principal.scopes.has(tool.scope))
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: `This connection lacks the "${tool.scope}" scope.` }],
            },
          };
        try {
          const value = await tool.run(params?.["arguments"], principal);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content:
                value instanceof ToolContent
                  ? value.content
                  : [{ type: "text", text: JSON.stringify(value, null, 2) }],
            },
          };
        } catch (error) {
          if (!(error instanceof ToolError)) console.error("mcp tool failed", error);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: error instanceof ToolError ? error.message : "Internal error.",
                },
              ],
            },
          };
        }
      }
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  return {
    handleMessage,

    /** ws 服务器监听之后告诉它自己的地址(agent 在本机,用回环地址)。 */
    setBaseUrl(url: string | null): void {
      baseUrl = url;
    },

    /** 给某个线程的 agent 会话签发令牌和 MCP 配置;服务器还没起来就没有。 */
    serversFor(threadId: string, projectId: string): RemoteMcpServerConfig[] {
      if (baseUrl === null) return [];
      const token = randomBytes(32).toString("hex");
      agentTokens.set(token, { threadId, projectId });
      return [
        {
          type: "http",
          name: "zulv",
          url: `${baseUrl}/mcp`,
          headers: [{ name: "Authorization", value: `Bearer ${token}` }],
        },
      ];
    },

    /** 线程的 agent 会话结束了:它的令牌作废。 */
    revokeThread(threadId: string): void {
      for (const [token, who] of agentTokens)
        if (who.threadId === threadId) agentTokens.delete(token);
    },

    /** agent 令牌 → 权限:只读,且限定在自己的项目;带上自己的线程(浏览器工具只操作这个线程的标签页)。 */
    agentPrincipal(token: string): McpPrincipal | null {
      const who = agentTokens.get(token);
      return who === undefined
        ? null
        : { scopes: new Set<Scope>(["read"]), projectId: who.projectId, threadId: who.threadId };
    },

    agentTokenCount: (): number => agentTokens.size,
  };
}

export type Mcp = ReturnType<typeof createMcp>;

export interface McpHttpOptions {
  readonly mcp: Mcp;
  /** Bearer 令牌 → 权限;无效返回 null。 */
  readonly authenticate: (token: string, address: string) => McpPrincipal | null | "throttled";
  readonly allowedOrigins: ReadonlySet<string>;
}

/**
 * POST /mcp。要求 `Authorization: Bearer …`;带了 Origin 头就必须在允许列表里
 * (防止恶意网页借 DNS rebinding 访问本机的 MCP)。不支持 SSE 流:GET 返回 405。
 */
export async function serveMcp(
  request: IncomingMessage,
  response: ServerResponse,
  options: McpHttpOptions,
): Promise<void> {
  const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
    response.writeHead(status, {
      ...(body === undefined ? {} : { "Content-Type": "application/json; charset=utf-8" }),
      ...headers,
    });
    response.end(body === undefined ? undefined : JSON.stringify(body));
  };

  const origin = request.headers.origin;
  if (origin !== undefined && !options.allowedOrigins.has(origin))
    return send(403, { error: "Forbidden origin." });
  if (request.method !== "POST") return send(405, { error: "Use POST." }, { Allow: "POST" });

  const header = request.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const principal =
    token === "" ? null : options.authenticate(token, request.socket.remoteAddress ?? "unknown");
  if (principal === "throttled") return send(429, { error: "Too many attempts." });
  if (principal === null)
    return send(401, { error: "Unauthorized." }, { "WWW-Authenticate": "Bearer" });

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return send(413, { error: "Body too large." });
    chunks.push(chunk);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }

  if (Array.isArray(parsed)) {
    const results = (
      await Promise.all(parsed.map((m) => options.mcp.handleMessage(m, principal)))
    ).filter((r) => r !== null);
    return results.length === 0 ? send(202) : send(200, results);
  }
  const result = await options.mcp.handleMessage(parsed, principal);
  return result === null ? send(202) : send(200, result);
}
