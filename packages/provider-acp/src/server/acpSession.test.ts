import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import { describe, expect, it } from "vite-plus/test";
import { acpModelCatalog, createAcpAdapter, promptSuggestionOf } from "./acpAdapter.ts";

type Message = { id?: number; method?: string; params?: any; result?: any };

/**
 * 内存里的脚本化 ACP agent:`on` 按方法名回应请求(返回 undefined 就不回),`notify` 发 session/update,
 * `ext` 发扩展通知。
 */
function scriptedAgent(
  on: (message: Message, agent: { notify: (update: unknown) => void }) => unknown,
  adapterOptions: {
    promptSuggestions?: () => boolean;
    contextInspect?: "claude-markdown" | "omp-text";
    branching?: boolean | "fork";
    planUpdates?: boolean;
    subagents?: boolean;
    vibeCompaction?: boolean;
    terminalOutput?: boolean;
    modePersistsGlobally?: boolean;
    imageFileResults?: { roots?: ReadonlyArray<string> };
  } = {},
) {
  const toAgent = new PassThrough();
  const fromAgent = new PassThrough();
  const sent: Message[] = [];
  const agent = {
    notify: (update: unknown) =>
      fromAgent.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } })}\n`,
      ),
    ext: (method: string, params: Record<string, unknown>) =>
      fromAgent.write(
        `${JSON.stringify({ jsonrpc: "2.0", method, params: { sessionId: "s1", ...params } })}\n`,
      ),
    /** 事后回应一个当时没回的请求(`{ id, result }` 或 `{ id, error }`)。 */
    reply: (message: Record<string, unknown>) =>
      fromAgent.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`),
  };
  let buffer = "";
  toAgent.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, newline)) as Message;
      buffer = buffer.slice(newline + 1);
      sent.push(message);
      if (message.method === undefined || message.id === undefined) continue;
      let result: unknown;
      try {
        result = on(message, agent);
      } catch (error) {
        // 抛错 = 回 JSON-RPC 错误
        fromAgent.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String(error) } })}\n`,
        );
        continue;
      }
      // undefined = 先不回(例如 prompt 一直在跑)
      if (result !== undefined)
        fromAgent.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
    }
  });
  const adapter = createAcpAdapter({
    connect: () => ({ input: fromAgent, output: toAgent, close: () => fromAgent.end() }),
    ...adapterOptions,
  });
  return { adapter, sent, agent };
}

const contextOption = (current: string) => ({
  id: "context_size",
  name: "Context",
  category: "model_config",
  type: "select",
  currentValue: current,
  options: [
    { value: "200k", name: "200K" },
    { value: "1m", name: "1M" },
  ],
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("AcpSession context management", () => {
  it("reports usage, learns /compact from the command list and compacts with it", async () => {
    const { adapter, sent, agent } = scriptedAgent((message, a) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          // 会话建好之前就公布命令和用量
          a.notify({
            sessionUpdate: "available_commands_update",
            availableCommands: [{ name: "compact", input: { hint: "instructions" } }],
          });
          a.notify({ sessionUpdate: "usage_update", used: 1200, size: 200_000 });
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    await session.whenReady?.(500);
    expect(events).toContainEqual({ type: "context.updated", used: 1200, size: 200_000 });
    expect(session.compaction()).toEqual({ native: true, instructions: true, automatic: true });
    const init = sent.find((m) => m.method === "initialize");
    expect(init?.params.clientCapabilities.session).toEqual({ compaction: {}, notices: {} });

    session.compact?.({ runId: "r1", instructions: "keep the file list" });
    await flush();
    const prompt = sent.find((m) => m.method === "session/prompt");
    expect(prompt?.params.prompt[0].text).toBe("/compact keep the file list");

    agent.notify({ sessionUpdate: "compaction_update", compactionId: "c1", status: "in_progress" });
    agent.notify({
      sessionUpdate: "compaction_summary_chunk",
      compactionId: "c1",
      content: { type: "text", text: "## Kept" },
    });
    agent.notify({
      sessionUpdate: "compaction_update",
      compactionId: "c1",
      status: "completed",
    });
    agent.notify({
      sessionUpdate: "usage_update",
      used: 300,
      size: 200_000,
      cost: { amount: 0.5, currency: "USD" },
    });
    await flush();
    const compactions = events.filter((event) => event.type === "compaction.updated");
    expect(compactions.map((event) => [event.status, event.summary, event.trigger])).toEqual([
      ["running", undefined, "manual"],
      ["running", "## Kept", "manual"],
      ["completed", "## Kept", "manual"],
    ]);
    expect(events.at(-1)).toEqual({
      type: "context.updated",
      used: 300,
      size: 200_000,
      cost: { amount: 0.5, currency: "USD" },
    });
    await session.close();
  });

  it("is not native when the agent publishes no /compact", async () => {
    const { adapter } = scriptedAgent((message, a) => {
      if (message.method === "session/new") {
        a.notify({
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "x" }],
        });
        return { sessionId: "s1" };
      }
      return message.method === "initialize" ? { protocolVersion: 1 } : null;
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    await session.whenReady?.(500);
    expect(session.compaction().native).toBe(false);
    await session.close();
  });

  it("switches the context size through its config option", async () => {
    const { adapter, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1", configOptions: [contextOption("200k")] };
        case "session/set_config_option":
          return { configOptions: [contextOption(message.params.value)] };
        default:
          return null;
      }
    });
    const session = await adapter.openSession({
      threadId: "t",
      cwd: "/tmp",
      contextWindow: 1_000_000,
    });
    expect(
      sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params),
    ).toEqual([{ sessionId: "s1", configId: "context_size", value: "1m" }]);
    expect(session.modelState().context?.current).toBe(1_000_000);
    // 已经是它、或没有这一档:什么都不做
    await session.setContextWindow(1_000_000);
    await session.setContextWindow(64_000);
    expect(sent.filter((m) => m.method === "session/set_config_option")).toHaveLength(1);
    await session.close();
  });

  it("synthesizes usage from the end-of-turn _meta when the agent sends no usage_update (grok)", async () => {
    const { adapter } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return {
            sessionId: "s1",
            configOptions: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "grok-4.7",
                options: [{ value: "grok-4.7", name: "Grok 4.7" }],
              },
            ],
            models: {
              currentModelId: "grok-4.7",
              availableModels: [
                { modelId: "grok-4.7", name: "Grok 4.7", _meta: { totalContextTokens: 256_000 } },
              ],
            },
          };
        case "session/prompt":
          return {
            stopReason: "end_turn",
            _meta: {
              totalTokens: 22_936,
              usage: {
                inputTokens: 22_901,
                outputTokens: 28,
                totalTokens: 22_929,
                cachedReadTokens: 1_664,
                cacheCreationTokens: 0,
                costUsdTicks: 434_740_000,
              },
            },
          };
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    await flush();
    expect(events.filter((event) => event.type === "context.updated")).toEqual([
      {
        type: "context.updated",
        used: 22_936,
        size: 256_000,
        cost: { amount: 0.043474, currency: "USD" },
        cache: { input: 22_901, read: 1_664, write: 0 },
      },
    ]);
    await session.close();
  });

  it("uses the top-level totalTokens for context size when turn usage adds up several requests (grok 2.0)", async () => {
    // 实测 2.0 工具回合:两个模型请求,`_meta.usage.totalTokens` 是两次之和(48966),
    // 顶层 `_meta.totalTokens` 才是回合结束时窗口里的 token 数(24506)。
    const { adapter } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return {
            sessionId: "s1",
            models: {
              currentModelId: "grok-4.7",
              availableModels: [
                { modelId: "grok-4.7", name: "Grok 4.7", _meta: { totalContextTokens: 256_000 } },
              ],
            },
          };
        case "session/prompt":
          return {
            stopReason: "end_turn",
            _meta: {
              totalTokens: 24_506,
              modelId: "grok-4.7",
              usage: {
                inputTokens: 48_886,
                outputTokens: 80,
                totalTokens: 48_966,
                cachedReadTokens: 48_512,
                cacheCreationTokens: 0,
                reasoningTokens: 50,
                modelCalls: 2,
                modelUsage: {
                  "grok-4.7": {
                    inputTokens: 48_886,
                    outputTokens: 80,
                    totalTokens: 48_966,
                    cachedReadTokens: 48_512,
                    cacheCreationTokens: 0,
                    reasoningTokens: 50,
                    modelCalls: 2,
                  },
                },
              },
            },
          };
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "run a tool" });
    await flush();
    await flush();
    const context = events.filter((event) => event.type === "context.updated").at(-1);
    expect(context).toEqual({
      type: "context.updated",
      used: 24_506,
      size: 256_000,
      cache: { input: 48_886, read: 48_512, write: 0 },
    });
    await session.close();
  });

  it("falls back to the nested usage.totalTokens when _meta has no top-level totalTokens (grok 1.x)", async () => {
    const { adapter } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return {
            stopReason: "end_turn",
            _meta: {
              usage: {
                inputTokens: 22_901,
                outputTokens: 28,
                totalTokens: 22_929,
                cachedReadTokens: 1_664,
                cacheCreationTokens: 0,
              },
            },
          };
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    await flush();
    expect(events.filter((event) => event.type === "context.updated")).toEqual([
      {
        type: "context.updated",
        used: 22_929,
        size: null,
        cache: { input: 22_901, read: 1_664, write: 0 },
      },
    ]);
    await session.close();
  });

  it("does not synthesize usage without the _meta extension", async () => {
    const { adapter } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          // 标准草案的 End-Turn Token Usage:只有 token 构成,不足以报上下文用量
          return { stopReason: "end_turn", usage: { inputTokens: 10, cachedReadTokens: 4 } };
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    await flush();
    expect(events.some((event) => event.type === "context.updated")).toBe(false);
    await session.close();
  });
});

describe("AcpSession subagent tool calls", () => {
  it("marks Droid's Task launch as a subagent card titled by its description (0.233.0 shape)", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    // 实测形状:没有 name 没有 _meta,标题就是工具名 "Task",rawInput 带 subagent_type
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "call_1",
      title: "Task",
      kind: "other",
      status: "pending",
      rawInput: {
        subagent_type: "explorer",
        description: "List current directory files",
        prompt: "Only job: list the files in the current working directory.",
        await: true,
      },
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_1",
      status: "completed",
      rawOutput: { text: "session_id: bc1a8d62-169f-4be2-942e-a840cc49dc7e\nlive.txt\nout.txt" },
    });
    await flush();
    const items = events.flatMap((event) => (event.type === "item.updated" ? [event.item] : []));
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.text).toBe("List current directory files");
      expect(item.tool).toEqual({ kind: "other", nativeId: "call_1", subagent: true });
    }
    expect(items[1]?.status).toBe("completed");
    await session.close();
  });

  it("marks Claude's Agent launch and its child calls, keeping them across updates", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "a1",
      title: "Explore the repo",
      kind: "think",
      status: "pending",
      _meta: { claudeCode: { toolName: "Agent" } },
    });
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Read a.ts",
      kind: "read",
      status: "pending",
      _meta: { claudeCode: { toolName: "Read", parentToolUseId: "a1" } },
    });
    agent.notify({ sessionUpdate: "tool_call_update", toolCallId: "a1", status: "completed" });
    await flush();
    const tools = events.flatMap((event) =>
      event.type === "item.updated" && event.item.tool !== null ? [event.item.tool] : [],
    );
    expect(tools).toEqual([
      { kind: "think", nativeId: "a1", subagent: true },
      { kind: "read", nativeId: "c1", parentId: "a1" },
      { kind: "think", nativeId: "a1", subagent: true },
    ]);
    await session.close();
  });

  it("nests opencode's child session tool calls under the subagent launch (2.5.1 shapes)", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    const childMeta = (id: string, title: string) => ({
      "opencode/child-session": { id, parentID: "s1", depth: 1, title },
    });
    // 后台子 agent:派出它的调用先返回,带子会话 id
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "call_a",
      name: "subagent",
      title: "subagent",
      kind: "think",
      status: "pending",
      rawInput: {},
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_a",
      status: "in_progress",
      title: "subagent",
      rawInput: { agent: "general", description: "Read a", prompt: "read a" },
    });
    // 前台子 agent:派出它的调用还在跑,只能按子任务标题对上
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "call_b",
      name: "subagent",
      title: "subagent",
      kind: "think",
      status: "in_progress",
      rawInput: { description: "Grep b", prompt: "grep b" },
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_a",
      status: "completed",
      rawOutput: { metadata: { sessionID: "ses_a", status: "running" } },
    });
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "ses_a:call_1",
      name: "read",
      title: "Read a: read",
      kind: "read",
      status: "pending",
      _meta: childMeta("ses_a", "Read a"),
    });
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "ses_b:call_2",
      name: "grep",
      title: "Grep b: grep",
      kind: "search",
      status: "pending",
      _meta: childMeta("ses_b", "Grep b"),
    });
    // 认不出派出者的子会话:保持平铺,标题不动
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "ses_x:call_3",
      title: "Other: bash",
      kind: "execute",
      status: "pending",
      _meta: childMeta("ses_x", "Other"),
    });
    await flush();
    const last = new Map<string, { text: string; tool: unknown }>();
    for (const event of events)
      if (event.type === "item.updated" && event.item.tool !== null)
        last.set(event.item.tool.nativeId, { text: event.item.text, tool: event.item.tool });
    expect([...last.values()]).toEqual([
      { text: "Read a", tool: { kind: "think", nativeId: "call_a", subagent: true } },
      { text: "Grep b", tool: { kind: "think", nativeId: "call_b", subagent: true } },
      { text: "read", tool: { kind: "read", nativeId: "ses_a:call_1", parentId: "call_a" } },
      { text: "grep", tool: { kind: "search", nativeId: "ses_b:call_2", parentId: "call_b" } },
      { text: "Other: bash", tool: { kind: "execute", nativeId: "ses_x:call_3" } },
    ]);
    await session.close();
  });

  it("keeps a subagent's own text and thoughts out of the main reply", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    const child = { claudeCode: { parentToolUseId: "a1" } };
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Let " } });
    agent.notify({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "child thinks" },
      _meta: child,
    });
    agent.notify({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "child says" },
      _meta: child,
    });
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "me" } });
    await flush();
    const deltas = events.flatMap((event) =>
      event.type === "item.delta" ? [[event.nativeKey, event.text]] : [],
    );
    expect(deltas).toEqual([
      ["a:1", "Let "],
      ["a:1", "me"],
    ]);
    await session.close();
  });
});

describe("AcpSession prompt suggestions", () => {
  const script = (message: Message) =>
    message.method === "initialize"
      ? { protocolVersion: 1 }
      : message.method === "session/new"
        ? { sessionId: "s1" }
        : null;
  const suggestion = (text: string) => ({
    sessionUpdate: "prompt_suggestions_update",
    suggestions: [{ prompt: [{ type: "text", text }] }],
  });

  it("declares the capability only when asked, and not for a throwaway session", async () => {
    const off = scriptedAgent(script);
    await off.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(
      off.sent.find((m) => m.method === "initialize")?.params.clientCapabilities.session,
    ).toEqual({ compaction: {}, notices: {} });

    const on = scriptedAgent(script, { promptSuggestions: () => true });
    await on.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(
      on.sent.find((m) => m.method === "initialize")?.params.clientCapabilities.session,
    ).toEqual({ compaction: {}, notices: {}, promptSuggestions: {} });

    const throwaway = scriptedAgent(script, { promptSuggestions: () => true });
    await throwaway.adapter.openSession({ threadId: "t", cwd: "/tmp", ephemeral: true });
    expect(
      throwaway.sent.find((m) => m.method === "initialize")?.params.clientCapabilities.session,
    ).toEqual({ compaction: {}, notices: {} });
  });

  it("turns the update into an event, and an empty list into a withdrawal", async () => {
    const { adapter, agent } = scriptedAgent(script, { promptSuggestions: () => true });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    agent.notify(suggestion("  Now add tests for it  "));
    agent.notify({ sessionUpdate: "prompt_suggestions_update", suggestions: [] });
    await flush();
    expect(events.filter((event) => event.type === "promptSuggestion.updated")).toEqual([
      { type: "promptSuggestion.updated", text: "Now add tests for it" },
      { type: "promptSuggestion.updated", text: null },
    ]);
  });

  it("ignores blanks, placeholders, bare tags and over-long text", () => {
    const of = (text: string) => promptSuggestionOf(suggestion(text) as never);
    expect(of("   ")).toBeNull();
    expect(of("_(no suggestion)_")).toBeNull();
    expect(of('<signal type="empty" />')).toBeNull();
    expect(of("x".repeat(501))).toBeNull();
    expect(of("run the tests")).toBe("run the tests");
  });
});

describe("AcpSession titles", () => {
  it("forwards a title from session_info_update and ignores updates without one", async () => {
    const { adapter, agent } = scriptedAgent((message) =>
      message.method === "initialize"
        ? { protocolVersion: 1 }
        : message.method === "session/new"
          ? { sessionId: "s1" }
          : null,
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    agent.notify({ sessionUpdate: "session_info_update", _meta: { x: 1 } });
    agent.notify({ sessionUpdate: "session_info_update", title: "  Retry policy  " });
    agent.notify({ sessionUpdate: "session_info_update", title: "   " });
    await flush();
    expect(events.filter((event) => event.type === "title.updated")).toEqual([
      { type: "title.updated", text: "Retry policy" },
    ]);
  });
});

describe("AcpSession context inspection", () => {
  const MARKDOWN =
    "## Context Usage\n\n**Tokens:** 20k / 200k (10%)\n\n### Estimated usage by category\n\n| Category | Tokens | Percentage |\n|---|---|---|\n| System prompt | 2k | 1% |\n| Messages | 18k | 9% |\n";

  it("only exists when enabled, probes /context and holds back a turn until it is done", async () => {
    const { adapter, sent } = scriptedAgent(
      (message, a) => {
        switch (message.method) {
          case "initialize":
            return { protocolVersion: 1 };
          case "session/new":
            return { sessionId: "s1" };
          case "session/prompt": {
            const text = message.params.prompt[0].text;
            if (text !== "/context") return undefined;
            a.notify({ sessionUpdate: "prompt_suggestions_update", suggestions: [] });
            a.notify({
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: MARKDOWN },
            });
            return { stopReason: "end_turn" };
          }
          default:
            return null;
        }
      },
      { contextInspect: "claude-markdown" },
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    const probing = session.inspectContext!();
    session.startTurn({ runId: "r1", text: "hi" });
    const result = await probing;
    expect(result).toEqual({
      categories: [
        { key: "systemPrompt", label: "System prompt", tokens: 2000 },
        { key: "messages", label: "Messages", tokens: 18_000 },
      ],
      used: 20_000,
      size: 200_000,
    });
    await flush();
    const prompts = sent
      .filter((message) => message.method === "session/prompt")
      .map((message) => message.params.prompt[0].text);
    expect(prompts).toEqual(["/context", "hi"]);
    // the probe's text and the suggestion withdrawal never reach the thread
    expect(events.some((event) => event.type === "item.delta")).toBe(false);
    expect(events.some((event) => event.type === "promptSuggestion.updated")).toBe(false);
    // no probing while a turn runs
    expect(await session.inspectContext!()).toBeNull();

    const plain = scriptedAgent((message) =>
      message.method === "initialize"
        ? { protocolVersion: 1 }
        : message.method === "session/new"
          ? { sessionId: "s1" }
          : null,
    );
    const other = await plain.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(other.inspectContext === undefined).toBe(true);
  });
});

describe("AcpSession steering", () => {
  const steeringAgent = (supported: boolean, outcome: () => string) =>
    scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return supported
            ? { protocolVersion: 1, _meta: { steering: { supported: true } } }
            : { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        case "_session/steering":
          return { outcome: outcome() };
        default:
          return null;
      }
    });

  it("injects into the running turn and starts a new text item after it", async () => {
    const { adapter, sent, agent } = steeringAgent(true, () => "injected");
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    expect(session.steering?.()).toBe(true);
    session.startTurn({ runId: "r1", text: "hi" });
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } });
    await flush();
    await expect(session.steerTurn!({ runId: "r1", steerId: "q1", text: "also" })).resolves.toBe(
      true,
    );
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "b" } });
    await flush();
    const steer = sent.find((m) => m.method === "_session/steering");
    expect(steer?.params).toEqual({
      sessionId: "s1",
      prompt: [{ type: "text", text: "also" }],
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    const keys = events.flatMap((event) =>
      event.type === "item.delta"
        ? [event.nativeKey]
        : event.type === "turn.steered"
          ? [`steered:${event.steerId}`]
          : [],
    );
    expect(keys).toEqual(["a:1", "steered:q1", "a:2"]);
  });

  it("keeps the message when the agent has no turn to take it", async () => {
    const { adapter } = steeringAgent(true, () => "promptRequired");
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    // 没有回合在跑:不发请求
    await expect(session.steerTurn!({ runId: "r1", steerId: "q1", text: "x" })).resolves.toBe(
      false,
    );
    session.startTurn({ runId: "r1", text: "hi" });
    await expect(session.steerTurn!({ runId: "r1", steerId: "q1", text: "x" })).resolves.toBe(
      false,
    );
    expect(events.some((event) => event.type === "turn.steered")).toBe(false);
  });

  it("does not steer agents that did not declare it", async () => {
    const { adapter, sent } = steeringAgent(false, () => "injected");
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(session.steering?.()).toBe(false);
    session.startTurn({ runId: "r1", text: "hi" });
    await expect(session.steerTurn!({ runId: "r1", steerId: "q1", text: "x" })).resolves.toBe(
      false,
    );
    expect(sent.some((m) => m.method === "_session/steering")).toBe(false);
  });
});

describe("AcpSession prompt queueing", () => {
  const qoderAgent = (promptQueueing: boolean) =>
    scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return {
            protocolVersion: 1,
            agentCapabilities: promptQueueing ? { _meta: { qoder: { promptQueueing: true } } } : {},
          };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });

  it("queues a follow-up session/prompt and keeps the segment boundary", async () => {
    const { adapter, sent, agent } = qoderAgent(true);
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    expect(session.steering?.()).toBe(true);
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } });
    await flush();
    await expect(session.steerTurn!({ runId: "r1", steerId: "q1", text: "also" })).resolves.toBe(
      true,
    );
    await flush();
    const prompts = sent.filter((message) => message.method === "session/prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]?.params).toEqual({
      sessionId: "s1",
      prompt: [{ type: "text", text: "also" }],
    });
    expect(sent.some((message) => message.method === "_session/steering")).toBe(false);
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "b" } });
    await flush();
    const keys = events.flatMap((event) =>
      event.type === "item.delta"
        ? [event.nativeKey]
        : event.type === "turn.steered"
          ? [`steered:${event.steerId}`]
          : [],
    );
    expect(keys).toEqual(["a:1", "steered:q1", "a:2"]);

    agent.reply({ id: prompts[0]!.id, result: { stopReason: "end_turn" } });
    await flush();
    expect(events.some((event) => event.type === "turn.terminal")).toBe(false);
    agent.reply({ id: prompts[1]!.id, result: { stopReason: "end_turn" } });
    await flush();
    expect(events.filter((event) => event.type === "turn.terminal")).toEqual([
      { type: "turn.terminal", runId: "r1", status: "completed", error: null },
    ]);
  });

  it("stays in the run when the queued prompt resolves in a later turn", async () => {
    const { adapter, sent, agent } = qoderAgent(true);
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "first" });
    await flush();
    await expect(session.steerTurn!({ runId: "r1", steerId: "q1", text: "second" })).resolves.toBe(
      true,
    );
    await flush();
    const prompts = sent.filter((message) => message.method === "session/prompt");
    agent.reply({ id: prompts[0]!.id, result: { stopReason: "end_turn" } });
    await flush();
    expect(events.some((event) => event.type === "turn.terminal")).toBe(false);
    agent.notify({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "later" },
    });
    await flush();
    expect(
      events.some(
        (event) => event.type === "item.delta" && event.runId === "r1" && event.text === "later",
      ),
    ).toBe(true);
    agent.reply({ id: prompts[1]!.id, result: { stopReason: "cancelled" } });
    await flush();
    expect(events.filter((event) => event.type === "turn.terminal")).toEqual([
      { type: "turn.terminal", runId: "r1", status: "interrupted", error: null },
    ]);
  });

  it("does not queue when the capability is missing or no turn is running", async () => {
    const plain = qoderAgent(false);
    const plainSession = await plain.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(plainSession.steering?.()).toBe(false);
    plainSession.startTurn({ runId: "r1", text: "hi" });
    await expect(
      plainSession.steerTurn!({ runId: "r1", steerId: "q1", text: "also" }),
    ).resolves.toBe(false);
    expect(plain.sent.filter((message) => message.method === "session/prompt")).toHaveLength(1);

    const qoder = qoderAgent(true);
    const qoderSession = await qoder.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    await expect(
      qoderSession.steerTurn!({ runId: "r1", steerId: "q1", text: "also" }),
    ).resolves.toBe(false);
    qoderSession.startTurn({ runId: "r1", text: "hi" });
    await expect(
      qoderSession.steerTurn!({ runId: "other", steerId: "q1", text: "also" }),
    ).resolves.toBe(false);
    expect(qoder.sent.filter((message) => message.method === "session/prompt")).toHaveLength(1);
  });
});

describe("AcpSession agent-initiated model changes", () => {
  /** 像 omp:进计划模式时自己换成计划用的模型和强度;`normalize` 让它把我们传的模型名改写成自己的写法。 */
  const ompLike = (normalize: (model: string) => string = (model) => model) => {
    const state = { model: "p/main", thinking: "medium", mode: "default" };
    const config = () => [
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: state.mode,
        options: [
          { value: "default", name: "Default" },
          { value: "plan", name: "Plan" },
        ],
      },
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: state.model,
        options: ["p/main", "p/plan", "p/other", "claude-sonnet-5"].map((value) => ({
          value,
          name: value,
        })),
      },
      {
        id: "thinking",
        name: "Thinking",
        category: "thought_level",
        type: "select",
        currentValue: state.thinking,
        options: ["off", "medium", "high"].map((value) => ({ value, name: value })),
      },
    ];
    const scripted = scriptedAgent((message, a) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1", configOptions: config() };
        case "session/set_config_option": {
          const { configId, value } = message.params as { configId: string; value: string };
          if (configId === "model") state.model = normalize(value);
          if (configId === "thinking") state.thinking = value;
          if (configId === "mode") {
            state.mode = value;
            if (value === "plan") Object.assign(state, { model: "p/plan", thinking: "high" });
          }
          // omp 先发通知再回响应
          a.notify({ sessionUpdate: "config_option_update", configOptions: config() });
          return { configOptions: config() };
        }
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    return { ...scripted, state, config };
  };

  it("reports the switch it made itself, even while the session was opening", async () => {
    const { adapter, agent, config, state } = ompLike();
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp", planMode: true });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    const changes = () => events.filter((event) => event.type === "model.changed");
    expect(changes()).toEqual([
      { type: "model.changed", modelId: "p/plan", thinkingLevel: "high" },
    ]);
    expect(session.modelState()).toMatchObject({
      modelId: "p/plan",
      thinking: { current: "high" },
    });

    // 我们自己换的:不报
    await session.setModel("p/main");
    await session.setThinkingLevel("off");
    await flush();
    expect(changes()).toHaveLength(1);

    // agent 自己换的(在 agent 里打 /switch)
    state.model = "p/other";
    agent.notify({ sessionUpdate: "config_option_update", configOptions: config() });
    await flush();
    expect(changes().at(-1)).toEqual({ type: "model.changed", modelId: "p/other" });
    expect(session.modelState().modelId).toBe("p/other");
    // 之后线程照常能切回来
    await session.setModel("p/main");
    expect(session.modelState().modelId).toBe("p/main");
  });

  it("does not mistake the agent's own spelling of the model we picked for a switch", async () => {
    const { adapter, agent, config } = ompLike((model) =>
      model === "sonnet" ? "claude-sonnet-5" : model,
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp", model: "sonnet" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    agent.notify({ sessionUpdate: "config_option_update", configOptions: config() });
    await flush();
    expect(events.filter((event) => event.type === "model.changed")).toEqual([]);
    expect(session.modelState().modelId).toBe("sonnet");
  });
});

describe("AcpSession extension progress", () => {
  it("turns omp's retry and compaction notifications into turn events", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    // 回合之外的不记
    agent.ext("_omp/retry/start", { attempt: 1, maxAttempts: 3, errorMessage: "429" });
    await flush();
    session.startTurn({ runId: "r1", text: "hi" });
    agent.ext("_omp/retry/start", {
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      errorMessage: "429",
    });
    agent.ext("_omp/retry/start", {
      attempt: 2,
      maxAttempts: 3,
      delayMs: 4000,
      errorMessage: "529",
    });
    agent.ext("_omp/retry/end", { attempt: 2, success: true });
    agent.ext("_omp/compaction/start", { reason: "threshold", action: "context-full" });
    agent.ext("_omp/compaction/end", {
      action: "context-full",
      aborted: false,
      tokensBefore: 9000,
    });
    // 别的会话的不记
    agent.ext("_omp/retry/start", { sessionId: "other", attempt: 1 });
    await flush();
    expect(
      events.filter(
        (event) => event.type === "retry.updated" || event.type === "compaction.updated",
      ),
    ).toEqual([
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        error: "429",
      },
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 2,
        maxAttempts: 3,
        delayMs: 4000,
        error: "529",
      },
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "succeeded",
        attempt: 2,
        maxAttempts: 3,
        error: "529",
      },
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:ext:1",
        status: "running",
        trigger: "auto",
      },
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:ext:1",
        status: "completed",
        trigger: "auto",
        tokensBefore: 9000,
      },
    ]);
  });

  it("turns vibe's _session/retrying into an uncapped retry that succeeds on the next output", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    // 回合之外的不记
    agent.ext("_session/retrying", { category: "rate_limited", detail: "429" });
    await flush();
    session.startTurn({ runId: "r1", text: "hi" });
    agent.ext("_session/retrying", { category: "rate_limited", detail: "429" });
    // 同一轮的下一次等待,次数本地累加,不封顶(没有 maxAttempts)
    agent.ext("_session/retrying", { category: "server_error", detail: "503" });
    // 别的会话的不记
    agent.ext("_session/retrying", { sessionId: "other", category: "rate_limited" });
    // usage_update 保活不算模型输出,不会提前算成功
    agent.notify({ sessionUpdate: "usage_update", used: 100, size: 400000 });
    await flush();
    expect(events.filter((event) => event.type === "retry.updated")).toEqual([
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 1,
        error: "429",
      },
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 2,
        error: "503",
      },
    ]);
    // 又有了模型的输出就算成功(vibe 的块都带 messageId)
    agent.notify({
      sessionUpdate: "agent_thought_chunk",
      messageId: "reasoning-1",
      content: { type: "text", text: "thinking" },
    });
    await flush();
    expect(events.filter((event) => event.type === "retry.updated").at(-1)).toEqual({
      type: "retry.updated",
      runId: "r1",
      nativeKey: "retry:1",
      status: "succeeded",
      attempt: 2,
      error: "503",
    });
    await session.close();
  });

  it("turns fx's modelResponseRecovery into an uncapped retry with a countdown", async () => {
    // 线格式照 fx 0.0.20 实测 probe:session_info_update 的 _meta.fx.modelResponseRecovery
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    const recovery = (state: string, attempt: number, seconds?: number) =>
      agent.notify({
        sessionUpdate: "session_info_update",
        _meta: {
          fx: {
            modelResponseRecovery: {
              state,
              attempt,
              cause: "offline",
              message:
                seconds === undefined
                  ? `Offline · retrying (try ${attempt + 1})`
                  : `Offline · retrying in ${seconds}s (try ${attempt + 1})`,
            },
          },
        },
      });
    // 回合之外的不记
    recovery("waiting", 1, 1);
    await flush();
    session.startTurn({ runId: "r1", text: "hi" });
    recovery("waiting", 1, 5);
    recovery("waiting", 1, 4);
    // 请求发出去了:等模型输出算成功,期间再来 waiting 还是同一轮(次数以 agent 报的为准)
    recovery("retrying", 1);
    recovery("waiting", 2, 2);
    recovery("retrying", 2);
    await flush();
    expect(events.filter((event) => event.type === "retry.updated")).toEqual([
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 1,
        delayMs: 5000,
        error: "offline",
      },
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 1,
        delayMs: 4000,
        error: "offline",
      },
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 2,
        delayMs: 2000,
        error: "offline",
      },
    ]);
    // 最后一次 retrying 之后有了模型输出就算成功
    agent.notify({
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: "hello" },
    });
    await flush();
    expect(events.filter((event) => event.type === "retry.updated").at(-1)).toEqual({
      type: "retry.updated",
      runId: "r1",
      nativeKey: "retry:1",
      status: "succeeded",
      attempt: 2,
      error: "offline",
    });
    await session.close();
  });
});

describe("AcpSession vibe compaction cards", () => {
  // 线格式照 3.2.3 实测(probe 2):手动 /compact 发摘要卡 + 检查点卡,自动压缩只有检查点卡
  const summaryStart = (id: string) => ({
    sessionUpdate: "tool_call",
    toolCallId: id,
    title: "Compacting conversation history...",
    kind: "other",
    status: "in_progress",
    content: [
      {
        type: "content",
        content: {
          type: "text",
          text: "Automatic context management, no approval required. This may take some time...",
        },
      },
    ],
  });
  const checkpointStart = (id: string, rawInput: Record<string, unknown>) => ({
    sessionUpdate: "tool_call",
    toolCallId: id,
    title: "Compacting context",
    kind: "think",
    status: "in_progress",
    rawInput,
    _meta: { checkpoint_kind: "compaction" },
    content: [{ type: "content", content: { type: "text", text: "Compacting context" } }],
  });
  const summaryEnd = (id: string, summary: string) => ({
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    title: "Compacted conversation history",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: summary } }],
  });
  const compactingAgent = (adapterOptions: { vibeCompaction?: boolean } = {}) =>
    scriptedAgent((message, a) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          a.notify({
            sessionUpdate: "available_commands_update",
            availableCommands: [{ name: "compact", input: { hint: "instructions" } }],
          });
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    }, adapterOptions);

  it("merges the summary card and the checkpoint card of a manual /compact into one compaction", async () => {
    const { adapter, agent } = compactingAgent({ vibeCompaction: true });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    await session.whenReady?.(500);
    session.compact?.({ runId: "r1" });
    await flush();
    // 实测顺序:摘要卡先起,检查点卡紧跟,摘要卡带着摘要正文完成;检查点卡一直不完成
    agent.notify(summaryStart("s-1"));
    agent.notify(checkpointStart("checkpoint-compaction-1", { trigger: "manual", attempt: 1 }));
    agent.notify(summaryEnd("s-1", "## Summary"));
    await flush();
    expect(events.filter((event) => event.type === "compaction.updated")).toEqual([
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:vibe:checkpoint-compaction-1",
        status: "running",
        trigger: "manual",
      },
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:vibe:checkpoint-compaction-1",
        status: "completed",
        trigger: "manual",
        summary: "## Summary",
      },
    ]);
    // 两张卡都不出工具卡片(检查点卡在 wire 上不完成,出了会转圈)
    expect(
      events.filter((event) => event.type === "item.updated" && event.item.type === "tool_call"),
    ).toEqual([]);
    await session.close();
  });

  it("turns an automatic compaction's checkpoint card into a compaction and settles it on its update", async () => {
    const { adapter, agent } = compactingAgent({ vibeCompaction: true });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    // 普通的工具调用不受影响
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "t-1",
      title: "Read",
      kind: "read",
      status: "completed",
    });
    agent.notify(checkpointStart("cp-1", { trigger: "automatic", currentContextTokens: 90_000 }));
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "cp-1",
      status: "completed",
      _meta: { checkpoint_kind: "compaction" },
    });
    await flush();
    expect(events.filter((event) => event.type === "compaction.updated")).toEqual([
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:vibe:cp-1",
        status: "running",
        trigger: "auto",
        tokensBefore: 90_000,
      },
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:vibe:cp-1",
        status: "completed",
        trigger: "auto",
      },
    ]);
    expect(
      events.filter(
        (event) =>
          event.type === "item.updated" &&
          event.item.type === "tool_call" &&
          event.item.tool?.nativeId === "t-1",
      ),
    ).toHaveLength(1);
    await session.close();
  });

  it("settles a checkpoint card the turn outlives by the turn's outcome", async () => {
    let promptId: number | undefined;
    const { adapter, agent } = scriptedAgent(
      (message) => {
        switch (message.method) {
          case "initialize":
            return { protocolVersion: 1 };
          case "session/new":
            return { sessionId: "s1" };
          case "session/prompt":
            promptId = message.id;
            return undefined;
          default:
            return null;
        }
      },
      { vibeCompaction: true },
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    // 检查点卡起了,完成更新却一直没来;回合正常结束时按回合结局收尾
    agent.notify(checkpointStart("cp-1", { trigger: "automatic" }));
    await flush();
    agent.reply({ id: promptId, result: { stopReason: "end_turn" } });
    await flush();
    expect(events.filter((event) => event.type === "compaction.updated").at(-1)).toEqual({
      type: "compaction.updated",
      runId: "r1",
      nativeKey: "c:vibe:cp-1",
      status: "completed",
      trigger: "auto",
    });
    expect(events.at(-1)).toMatchObject({ type: "turn.terminal", status: "completed" });
    await session.close();
  });

  it("reports a failed summary card with its error", async () => {
    const { adapter, agent } = compactingAgent({ vibeCompaction: true });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    await session.whenReady?.(500);
    session.compact?.({ runId: "r1" });
    await flush();
    agent.notify(summaryStart("s-1"));
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "s-1",
      title: "Compaction failed",
      status: "failed",
      rawOutput: "boom",
    });
    await flush();
    // 没有检查点卡,摘要卡自己成一条
    expect(events.filter((event) => event.type === "compaction.updated")).toEqual([
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:vibe:summary:s-1",
        status: "failed",
        trigger: "manual",
        error: "boom",
      },
    ]);
    await session.close();
  });

  it("leaves the cards as ordinary tool calls when the option is off", async () => {
    const { adapter, agent } = compactingAgent();
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    agent.notify(summaryStart("s-1"));
    agent.notify(checkpointStart("cp-1", { trigger: "automatic" }));
    await flush();
    expect(events.filter((event) => event.type === "compaction.updated")).toEqual([]);
    expect(
      events.flatMap((event) =>
        event.type === "item.updated" && event.item.type === "tool_call"
          ? [event.item.tool?.nativeId]
          : [],
      ),
    ).toEqual(["s-1", "cp-1"]);
    await session.close();
  });
});

describe("AcpSession Codex tool output, images and retries", () => {
  const codexAgent = (reply: (message: Message) => unknown = () => undefined) =>
    scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return reply(message);
        default:
          return null;
      }
    });

  const toolDetails = (events: AdapterEvent[], id: string) =>
    events.flatMap((event) =>
      event.type === "item.updated" && event.nativeKey === `t:${id}` ? [event.item.detail] : [],
    );

  it("shows command output that codex-acp streams in _meta, with a non-zero exit code", async () => {
    const { adapter, agent } = codexAgent();
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    // 2026-12 用 codex-acp 2.16.1 录下来的:终端命令
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "exec-1",
      kind: "execute",
      title: "for i in 1 2 3",
      status: "in_progress",
      content: [{ type: "terminal", terminalId: "exec-1" }],
      rawInput: { command: '/bin/zsh -lc "echo line"' },
      _meta: {
        terminal_info: { cwd: "/tmp", terminal_id: "exec-1" },
        terminal_output_delta: { data: "line-1\n", terminal_id: "exec-1" },
      },
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "exec-1",
      _meta: { terminal_output_delta: { data: "line-2\n", terminal_id: "exec-1" } },
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "exec-1",
      status: "failed",
      _meta: { terminal_exit: { exit_code: 3, signal: null, terminal_id: "exec-1" } },
    });
    // 读 / 列目录的命令:没有 terminal 块,rawOutput 只有退出码
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "exec-2",
      kind: "read",
      title: "List files",
      status: "in_progress",
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "exec-2",
      status: "completed",
      rawOutput: { exit_code: 0 },
      _meta: { terminal_output_delta: { data: "a.ts\n", terminal_id: "exec-2" } },
    });
    await flush();
    expect(toolDetails(events, "exec-1").at(-1)).toEqual({
      input: '/bin/zsh -lc "echo line"',
      outputs: [
        { type: "text", text: "line-1\nline-2\n" },
        { type: "text", text: "Exit code: 3" },
      ],
    });
    expect(toolDetails(events, "exec-2").at(-1)).toEqual({
      outputs: [{ type: "text", text: "a.ts\n" }],
    });
    await session.close();
  });

  it("shows generated images once, but not images that a read or an MCP tool returned", async () => {
    const { adapter, agent } = codexAgent();
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "draw" });
    await flush();
    const image = {
      type: "content",
      content: { type: "image", data: "iVBOR", mimeType: "image/png" },
    };
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "ig-1",
      kind: "other",
      title: "Image generation",
      status: "in_progress",
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "ig-1",
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "Revised prompt: a cat" } },
        image,
      ],
      rawOutput: { status: "completed", revisedPrompt: "a cat", result: "iVBOR" },
    });
    // 同一份 content 再来一次不重复发
    agent.notify({ sessionUpdate: "tool_call_update", toolCallId: "ig-1", status: "completed" });
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "mcp-1",
      kind: "execute",
      title: "browser_screenshot",
      status: "completed",
      content: [image],
      _meta: { is_mcp_tool_call: true },
    });
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "read-1",
      kind: "read",
      title: "Read shot.png",
      status: "completed",
      content: [image],
    });
    await flush();
    expect(events.filter((event) => event.type === "item.image")).toEqual([
      {
        type: "item.image",
        runId: "r1",
        nativeKey: "i:t:ig-1:0",
        mimeType: "image/png",
        data: "iVBOR",
      },
    ]);
    // 不退回 rawOutput(里面的 result 是图片的 base64)
    expect(toolDetails(events, "ig-1").at(-1)).toEqual({
      outputs: [{ type: "text", text: "Revised prompt: a cat" }],
    });
    await session.close();
  });

  it("turns Codex reconnects into a retry that succeeds on the next output, and other errors into notices", async () => {
    const { adapter, agent } = codexAgent();
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    const codexError = (error: Record<string, unknown>) =>
      agent.notify({ sessionUpdate: "session_info_update", _meta: { codex: { error } } });
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    codexError({
      message: "Reconnecting... 1/5",
      additionalDetails: "stream disconnected",
      willRetry: true,
    });
    codexError({
      message: "Reconnecting... 2/5",
      additionalDetails: "stream disconnected",
      willRetry: true,
    });
    // codex-acp 自己写的一段(没有 messageId)不算模型的输出
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "note" } });
    agent.notify({
      sessionUpdate: "agent_message_chunk",
      messageId: "msg_1",
      content: { type: "text", text: "back" },
    });
    codexError({ message: "Reconnecting... waiting for network", willRetry: true });
    codexError({ message: "Reconnecting... waiting for network", willRetry: true });
    codexError({ message: "background turn failed", willRetry: false, turnId: "other" });
    await flush();
    expect(
      events.filter((event) => event.type === "retry.updated" || event.type === "notice.added"),
    ).toEqual([
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 1,
        maxAttempts: 5,
        error: "stream disconnected",
      },
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "waiting",
        attempt: 2,
        maxAttempts: 5,
        error: "stream disconnected",
      },
      {
        type: "retry.updated",
        runId: "r1",
        nativeKey: "retry:1",
        status: "succeeded",
        attempt: 2,
        maxAttempts: 5,
        error: "stream disconnected",
      },
      { type: "notice.added", runId: "r1", text: "Reconnecting... waiting for network" },
      { type: "notice.added", runId: "r1", text: "background turn failed" },
    ]);
    await session.close();
  });

  it("ends a Codex retry with the turn when the retries run out", async () => {
    let promptId: number | undefined;
    const { adapter, agent } = codexAgent((message) => {
      promptId = message.id;
      return undefined;
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    const reconnect = (message: string) =>
      agent.notify({
        sessionUpdate: "session_info_update",
        _meta: { codex: { error: { message, additionalDetails: "503", willRetry: true } } },
      });
    // 回合之外的不记
    reconnect("Reconnecting... 1/5");
    await flush();
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    reconnect("Reconnecting... 5/5");
    // 最终的原因是 codex-acp 自己写的一段正文,不算重试成功
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "503" } });
    await flush();
    agent.reply({ id: promptId, error: { code: -32603, message: "Codex turn failed." } });
    await flush();
    expect(
      events.filter((event) => event.type === "retry.updated" || event.type === "turn.terminal"),
    ).toMatchObject([
      { type: "retry.updated", status: "waiting", attempt: 5, maxAttempts: 5 },
      { type: "retry.updated", status: "failed", attempt: 5, maxAttempts: 5, error: "503" },
      { type: "turn.terminal", status: "failed" },
    ]);
    await session.close();
  });

  it("turns opencode's retry status into one retry that succeeds on output after it restarts", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    const retry = (value: unknown) =>
      agent.notify({ sessionUpdate: "session_info_update", _meta: { "opencode/retry": value } });
    const scheduled = (attempt: number) => ({
      attempt,
      nextRetryAt: new Date(Date.now() + 5000).toISOString(),
      error: { type: "provider.overloaded", message: "Overloaded" },
    });
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    retry(scheduled(1));
    retry(null);
    // 重试又失败了:同一轮的下一次;等待期间不会因为别的更新算成功
    retry(scheduled(2));
    agent.notify({ sessionUpdate: "usage_update", used: 10, size: 100 });
    retry(null);
    agent.notify({
      sessionUpdate: "agent_message_chunk",
      messageId: "msg_1",
      content: { type: "text", text: "ok" },
    });
    await flush();
    const retries = events.filter((event) => event.type === "retry.updated");
    expect(retries).toMatchObject([
      { status: "waiting", attempt: 1, nativeKey: "retry:1", error: "Overloaded" },
      { status: "waiting", attempt: 2, nativeKey: "retry:1" },
      { status: "succeeded", attempt: 2, nativeKey: "retry:1" },
    ]);
    for (const event of retries) expect(event).not.toHaveProperty("maxAttempts");
    const delay = (retries[0] as { delayMs?: number }).delayMs ?? 0;
    expect(delay).toBeGreaterThan(4000);
    expect(delay).toBeLessThanOrEqual(5000);
    await session.close();
  });
});

describe("AcpSession deepseek-acp terminal cards", () => {
  // 线格式照 deepseek-acp 0.14.0 源码:只对声明了 clientCapabilities._meta.terminal_output 的客户端
  // 发终端卡片；结果更新**不带 content**(发了会冲掉调用侧的终端块)，输出整份在
  // _meta.terminal_output({ terminal_id, data })，退出码在 _meta.terminal_exit；不声明就降级成围栏文本块
  const deepseekAgent = (adapterOptions: { terminalOutput?: boolean } = {}) =>
    scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    }, adapterOptions);

  it("declares the Zed terminal _meta convention only when the option is on", async () => {
    const on = deepseekAgent({ terminalOutput: true });
    const onSession = await on.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const off = deepseekAgent();
    const offSession = await off.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const capsOf = (sent: Message[]) =>
      sent.find((m) => m.method === "initialize")?.params.clientCapabilities;
    expect(capsOf(on.sent)?._meta).toEqual({ terminal_output: true });
    expect(capsOf(off.sent)?._meta).toBeUndefined();
    // close 要等连接退出的兜底定时器(这个 harness 里约 3 秒),两个并发关才不超测试超时
    await Promise.all([onSession.close(), offSession.close()]);
  });

  it("shows command output that arrives only in _meta on the result update, with the exit code", async () => {
    const { adapter, agent } = deepseekAgent({ terminalOutput: true });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "bash-1",
      kind: "execute",
      title: "npm test",
      status: "in_progress",
      rawInput: { command: "npm test" },
      _meta: { terminal_info: { terminal_id: "bash-1", cwd: "/tmp" } },
    });
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "bash-1",
      status: "failed",
      _meta: {
        terminal_output: { terminal_id: "bash-1", data: "1 passing\n2 failing\n" },
        terminal_exit: { terminal_id: "bash-1", exit_code: 1 },
      },
    });
    await flush();
    const details = events.flatMap((event) =>
      event.type === "item.updated" && event.nativeKey === `t:bash-1` ? [event.item.detail] : [],
    );
    expect(details.at(-1)).toEqual({
      input: "npm test",
      outputs: [
        { type: "text", text: "1 passing\n2 failing\n" },
        { type: "text", text: "Exit code: 1" },
      ],
    });
    await session.close();
  });
});

describe("AcpSession URL forms and background questions", () => {
  const plainAgent = () =>
    scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });

  it("asks to open a URL, answers accept on open and closes the card when the agent says it is done", async () => {
    const { adapter, agent, sent } = plainAgent();
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(
      sent.find((m) => m.method === "initialize")?.params.clientCapabilities.elicitation,
    ).toEqual({
      form: {},
      url: {},
    });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    const urlForm = (id: number, url: string, elicitationId: string) =>
      agent.reply({
        id,
        method: "elicitation/create",
        params: {
          sessionId: "s1",
          mode: "url",
          message: "Authenticate with MCP server linear",
          url,
          elicitationId,
        },
      });
    urlForm(900, "https://auth.example.com/login", "e1");
    urlForm(901, "https://auth.example.com/other", "e2");
    // 不是 http(s) 的直接取消
    urlForm(902, "file:///etc/passwd", "e3");
    await flush();
    expect(events.filter((event) => event.type === "request.opened")).toEqual([
      {
        type: "request.opened",
        runId: "r1",
        nativeKey: "u:900",
        title: "Authenticate with MCP server linear",
        options: [
          { optionId: "open", name: "Open", kind: "allow_once" },
          { optionId: "cancel", name: "Cancel", kind: "reject_once" },
        ],
        url: "https://auth.example.com/login",
      },
      expect.objectContaining({ nativeKey: "u:901" }),
    ]);
    session.respondToRequest({ nativeKey: "u:900", optionId: "open" });
    agent.reply({ method: "elicitation/complete", params: { elicitationId: "e2" } });
    await flush();
    const answers = Object.fromEntries(
      sent.filter((m) => m.method === undefined && m.id! >= 900).map((m) => [m.id, m.result]),
    );
    expect(answers).toEqual({
      900: { action: "accept" },
      901: { action: "accept" },
      902: { action: "cancel" },
    });
    expect(events).toContainEqual({ type: "request.closed", runId: "r1", nativeKey: "u:901" });
    await session.close();
  });

  it("answers a request the agent withdraws with $/cancel_request as cancelled and closes its card", async () => {
    let promptId: number | undefined;
    const { adapter, agent, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          promptId = message.id;
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    agent.reply({
      id: 920,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { toolCallId: "c1", title: "rm -rf build", kind: "execute" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      },
    });
    const form = (id: number, meta?: unknown) =>
      agent.reply({
        id,
        method: "elicitation/create",
        params: {
          sessionId: "s1",
          mode: "form",
          message: "Which store?",
          requestedSchema: { type: "object", properties: { question_0: { type: "string" } } },
          ...(meta === undefined ? {} : { _meta: meta }),
        },
      });
    form(921);
    form(922, { codex: { delivery: "async" } });
    await flush();
    const cancelRequest = (requestId: number) =>
      agent.reply({ method: "$/cancel_request", params: { requestId } });
    cancelRequest(920);
    cancelRequest(921);
    // 不认识的 id 不管
    cancelRequest(999);
    await flush();
    const answerOf = (id: number) => sent.find((m) => m.id === id && m.method === undefined);
    expect(answerOf(920)?.result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(answerOf(921)?.result).toEqual({ action: "cancel" });
    expect(answerOf(999)).toBeUndefined();
    expect(events.filter((event) => event.type === "request.closed")).toEqual([
      { type: "request.closed", runId: "r1", nativeKey: "p:920" },
      { type: "request.closed", runId: "r1", nativeKey: "q:921" },
    ]);
    expect(() => session.respondToRequest({ nativeKey: "p:920", optionId: "allow" })).toThrow();
    // 不挡回合的提问回合结束后才撤回:也收掉,并标明是不挡回合的
    agent.reply({ id: promptId, result: { stopReason: "end_turn" } });
    await flush();
    cancelRequest(922);
    await flush();
    expect(answerOf(922)?.result).toEqual({ action: "cancel" });
    expect(events.at(-1)).toEqual({
      type: "request.closed",
      runId: "r1",
      nativeKey: "q:922",
      background: true,
    });
    await session.close();
  });

  it("keeps a background question open after the turn ends, and still sends its answer", async () => {
    let promptId: number | undefined;
    const { adapter, agent, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          promptId = message.id;
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    const form = (id: number, meta?: unknown) =>
      agent.reply({
        id,
        method: "elicitation/create",
        params: {
          sessionId: "s1",
          mode: "form",
          message: "Which store?",
          requestedSchema: { type: "object", properties: { question_0: { type: "string" } } },
          ...(meta === undefined ? {} : { _meta: meta }),
        },
      });
    form(910, { codex: { delivery: "async" } });
    form(911);
    await flush();
    expect(events.filter((event) => event.type === "request.opened")).toMatchObject([
      { nativeKey: "q:910", background: true },
      { nativeKey: "q:911" },
    ]);
    expect(
      events.find((e) => e.type === "request.opened" && e.nativeKey === "q:911"),
    ).not.toHaveProperty("background");
    agent.reply({ id: promptId, result: { stopReason: "end_turn" } });
    await flush();
    // 挡回合的那个随回合结束取消,不挡的还开着
    expect(sent.find((m) => m.id === 911 && m.method === undefined)?.result).toEqual({
      action: "cancel",
    });
    expect(sent.some((m) => m.id === 910 && m.method === undefined)).toBe(false);
    session.respondToRequest({
      nativeKey: "q:910",
      optionId: "submit",
      answers: [{ key: "question_0", values: [], other: "Postgres" }],
    });
    await flush();
    expect(sent.find((m) => m.id === 910 && m.method === undefined)?.result).toEqual({
      action: "accept",
      content: { question_0: "Postgres" },
    });
    await session.close();
  });
});

describe("AcpSession titles", () => {
  it("writes the title into the agent's session once, only when the agent supports it", async () => {
    const make = (title: boolean) =>
      scriptedAgent((message) => {
        switch (message.method) {
          case "initialize":
            return {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: title ? { title: {} } : {} },
            };
          case "session/new":
            return { sessionId: "s1" };
          default:
            return null;
        }
      });
    const on = make(true);
    const session = await on.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    await session.setTitle?.("Fix the login bug");
    await session.setTitle?.("Fix the login bug");
    await session.setTitle?.("Login bug");
    expect(on.sent.filter((m) => m.method === "session/set_title").map((m) => m.params)).toEqual([
      { sessionId: "s1", title: "Fix the login bug" },
      { sessionId: "s1", title: "Login bug" },
    ]);
    const off = make(false);
    const plain = await off.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    await plain.setTitle?.("Anything");
    expect(off.sent.some((m) => m.method === "session/set_title")).toBe(false);
  });
});

describe("listModels", () => {
  const modelOption = {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "gpt-6",
    options: [
      { value: "gpt-6", name: "GPT-6" },
      { value: "gpt-6-luna", name: "Luna" },
    ],
  };

  it("asks session/options without opening a session when the agent offers it", async () => {
    const { adapter, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { options: {} } },
          };
        case "session/options":
          return { configOptions: [modelOption] };
        default:
          return null;
      }
    });
    const catalog = await adapter.listModels!({ cwd: "/tmp" });
    expect(catalog.models.map((model) => model.id)).toEqual(["gpt-6", "gpt-6-luna"]);
    expect(catalog.currentId).toBe("gpt-6");
    expect(sent.find((m) => m.method === "session/options")?.params).toEqual({ cwd: "/tmp" });
    expect(sent.some((m) => m.method === "session/new")).toBe(false);
  });

  it("falls back to a throwaway session when session/options fails", async () => {
    const { adapter, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { options: {} } },
          };
        case "session/options":
          throw new Error("nope");
        case "session/new":
          return { sessionId: "s1", configOptions: [modelOption] };
        default:
          return null;
      }
    });
    const catalog = await adapter.listModels!({ cwd: "/tmp" });
    expect(catalog.models).toHaveLength(2);
    expect(sent.some((m) => m.method === "session/new")).toBe(true);
  });
});

describe("AcpSession speed", () => {
  const speedOption = (current: string) => ({
    id: "fast-mode",
    name: "Speed",
    category: "speed",
    type: "select",
    currentValue: current,
    options: [
      { value: "off", name: "Standard", description: "Default speed, normal usage" },
      { value: "fast", name: "Fast", description: "1.5x speed, increased usage" },
    ],
  });

  it("reads the speed option, switches it and reports it in the model catalog", async () => {
    const { adapter, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1", configOptions: [speedOption("off")] };
        case "session/set_config_option":
          return { configOptions: [speedOption(message.params.value)] };
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(session.modelState().speed).toEqual({
      current: "off",
      available: [
        { id: "off", name: "Standard", description: "Default speed, normal usage" },
        { id: "fast", name: "Fast", description: "1.5x speed, increased usage" },
      ],
    });
    await session.setSpeed?.("fast");
    // 已经是它、或当前模型没有这一档:什么都不发
    await session.setSpeed?.("fast");
    await session.setSpeed?.("ultrafast");
    expect(
      sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params),
    ).toEqual([{ sessionId: "s1", configId: "fast-mode", value: "fast" }]);
    expect(session.modelState().speed?.current).toBe("fast");
  });

  it("puts the speeds on the current model in the catalog", () => {
    const catalog = acpModelCatalog({
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "gpt-6",
          options: [{ value: "gpt-6", name: "GPT-6" }],
        },
        speedOption("off"),
      ],
    } as never);
    expect(catalog.models[0]?.capabilities?.speeds?.map((speed) => speed.id)).toEqual([
      "off",
      "fast",
    ]);
  });
});

describe("AcpSession Factory Droid modes", () => {
  // 0.233.0 实测:modes 旧写法和 autonomy_level 配置项同时给,五档切换都走 session/set_config_option
  const droidModes = (current: string) => ({
    modes: {
      currentModeId: current,
      availableModes: ["normal", "spec", "auto-low", "auto-medium", "auto-high"].map((id) => ({
        id,
        name: id,
      })),
    },
    configOptions: [
      {
        id: "autonomy_level",
        name: "Autonomy Level",
        category: "mode",
        type: "select",
        currentValue: current,
        options: ["normal", "spec", "auto-low", "auto-medium", "auto-high"].map((value) => ({
          value,
          name: value,
        })),
      },
    ],
  });

  it("maps the four runtime modes onto the autonomy levels and learns smart-approve", async () => {
    const { adapter, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1", ...droidModes("normal") };
        case "session/set_config_option":
          return droidModes(message.params.value);
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    // auto-medium 是 agent 侧按风险分级自动批准 → 算分类器审批档;spec 是计划档
    expect(session.smartApprove?.()).toBe(true);
    expect(session.planMode?.()).toBe("native");

    await session.setRuntimeMode("smart-approve");
    await session.setRuntimeMode("full-access");
    await session.setRuntimeMode("auto-accept-edits");
    await session.setRuntimeMode("approval-required");
    await session.setPlanMode?.(true);
    await session.setPlanMode?.(false);
    expect(
      sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params),
    ).toEqual([
      { sessionId: "s1", configId: "autonomy_level", value: "auto-medium" },
      { sessionId: "s1", configId: "autonomy_level", value: "auto-high" },
      { sessionId: "s1", configId: "autonomy_level", value: "auto-low" },
      { sessionId: "s1", configId: "autonomy_level", value: "normal" },
      { sessionId: "s1", configId: "autonomy_level", value: "spec" },
      // 退出计划回到权限模式对应的档
      { sessionId: "s1", configId: "autonomy_level", value: "normal" },
    ]);
    await session.close();
  });
});

describe("AcpSession DeepSeek sandbox modes", () => {
  // 0.14.0 实测 probe:权限在 sandbox 配置项(category "mode")，计划在 modes 旧写法，两条轴分离;
  // workspace-write 下工作区内写入一个权限请求都不发，所以受监督必须映到 read-only
  const dshModes = (current: string) => ({
    modes: {
      currentModeId: "default",
      availableModes: [
        { id: "default", name: "常规" },
        { id: "plan", name: "计划" },
      ],
    },
    configOptions: [
      {
        id: "sandbox",
        name: "文件权限",
        category: "mode",
        type: "select",
        currentValue: current,
        options: ["read-only", "workspace-write", "danger-full-access"].map((value) => ({
          value,
          name: value,
        })),
      },
    ],
  });

  it("maps the four runtime modes onto the sandbox tiers on the config-option axis", async () => {
    const { adapter, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1", ...dshModes("workspace-write") };
        case "session/set_config_option":
          return dshModes(message.params.value);
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    // 计划在 modes 轴、权限在 sandbox 轴，分离；dsh 没有分类器档
    expect(session.planMode?.()).toBe("native");
    expect(session.smartApprove?.()).toBe(false);

    await session.setRuntimeMode("approval-required");
    await session.setRuntimeMode("auto-accept-edits");
    await session.setRuntimeMode("smart-approve");
    await session.setRuntimeMode("full-access");
    expect(
      sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params),
    ).toEqual([
      { sessionId: "s1", configId: "sandbox", value: "read-only" },
      { sessionId: "s1", configId: "sandbox", value: "workspace-write" },
      { sessionId: "s1", configId: "sandbox", value: "read-only" },
      { sessionId: "s1", configId: "sandbox", value: "danger-full-access" },
    ]);
    // 权限切换不动计划轴
    expect(sent.filter((m) => m.method === "session/set_mode")).toEqual([]);
    await session.close();
  });
});

describe("AcpSession Qoder modes", () => {
  // 1.1.86 实测:session/new 同时给 modes 旧写法和 configOptions(mode 配置项);权限切换走 configOptions
  const qoderModes = (current: string) => ({
    modes: {
      currentModeId: current,
      availableModes: ["default", "acceptEdits", "auto", "dontAsk", "yolo"].map((id) => ({
        id,
        name: id,
      })),
    },
    configOptions: [
      {
        id: "mode",
        name: "Session Mode",
        category: "mode",
        type: "select",
        currentValue: current,
        options: ["default", "acceptEdits", "auto", "dontAsk", "yolo"].map((value) => ({
          value,
          name: value,
        })),
      },
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "auto",
        options: [
          { value: "auto", name: "Auto (default)", description: "Vision · 0.30x Credit" },
          { value: "efficient", name: "Efficient", description: "Vision · 0.00x Credit" },
        ],
      },
    ],
  });

  it("maps the permission modes and reports Qoder's auto as smart-approve", async () => {
    const { adapter, sent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1", ...qoderModes("default") };
        case "session/set_config_option":
          return qoderModes(message.params.value);
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    // Qoder 没有计划档;auto 是 agent 侧分类器审批
    expect(session.planMode?.()).toBe("none");
    expect(session.smartApprove?.()).toBe(true);
    await session.setRuntimeMode("smart-approve");
    await session.setRuntimeMode("full-access");
    await session.setRuntimeMode("auto-accept-edits");
    await session.setRuntimeMode("approval-required");
    expect(
      sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params),
    ).toEqual([
      { sessionId: "s1", configId: "mode", value: "auto" },
      { sessionId: "s1", configId: "mode", value: "yolo" },
      { sessionId: "s1", configId: "mode", value: "acceptEdits" },
      { sessionId: "s1", configId: "mode", value: "default" },
    ]);
    await session.close();
  });
});

describe("AcpSession globally persisted modes (fx)", () => {
  // fx 0.0.20 实测 probe:mode 配置项(category "mode"),改它会写穿 ~/.fx/settings.json 的 permission_mode
  const fxModes = (current: string) => ({
    configOptions: [
      {
        id: "mode",
        name: "Session Mode",
        category: "mode",
        type: "select",
        currentValue: current,
        options: ["auto", "ask", "full-access"].map((value) => ({ value, name: value })),
      },
    ],
  });

  const fxAgent = (message: Message) => {
    switch (message.method) {
      case "initialize":
        return { protocolVersion: 1 };
      case "session/new":
        return { sessionId: "s1", ...fxModes("full-access") };
      case "session/set_config_option":
        return fxModes(message.params.value);
      default:
        return null;
    }
  };

  it("records a switched mode for the caller to warn about, once per actual switch", async () => {
    const { adapter } = scriptedAgent(fxAgent, { modePersistsGlobally: true });
    // 开会话就带权限模式:受监督 → ask,切成功记下待提示
    const session = await adapter.openSession({
      threadId: "t",
      cwd: "/tmp",
      runtimeMode: "approval-required",
    });
    expect(session.consumeGlobalModeSwitch?.()).toBe("approval-required");
    // 取过一次就清空;模式没再变不重复记
    expect(session.consumeGlobalModeSwitch?.()).toBeNull();
    await session.setRuntimeMode("approval-required");
    expect(session.consumeGlobalModeSwitch?.()).toBeNull();
    // 换一个模式再记一次
    await session.setRuntimeMode("full-access");
    expect(session.consumeGlobalModeSwitch?.()).toBe("full-access");
    expect(session.consumeGlobalModeSwitch?.()).toBeNull();
    await session.close();
  });

  it("records nothing when the option is off", async () => {
    const { adapter } = scriptedAgent(fxAgent);
    const session = await adapter.openSession({
      threadId: "t",
      cwd: "/tmp",
      runtimeMode: "approval-required",
    });
    await session.setRuntimeMode("full-access");
    expect(session.consumeGlobalModeSwitch?.()).toBeNull();
    await session.close();
  });
});

describe("AcpSession subagent sessions", () => {
  it("marks a subagent card failed when its work ends with an error or is cancelled", async () => {
    const { adapter, agent } = scriptedAgent(
      (message) => {
        switch (message.method) {
          case "initialize":
            return { protocolVersion: 1 };
          case "session/new":
            return { sessionId: "s1" };
          case "session/prompt":
            return undefined;
          default:
            return null;
        }
      },
      { subagents: true },
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    // codex-acp 2.16.1 的写法:`stopReason` 是字符串,失败原因在 `state.error`
    const idle = (child: string, state: Record<string, unknown>) =>
      agent.notify({
        sessionUpdate: "subagent_update",
        sessionId: child,
        title: child,
        state: { state: "idle", ...state },
      });
    idle("ok", { stopReason: "end_turn" });
    idle("broken", {
      stopReason: "error",
      error: { code: -32603, message: "Subagent work failed" },
    });
    idle("stopped", { stopReason: "cancelled" });
    idle("silent", {});
    await flush();
    const last = new Map(
      events.flatMap((event) =>
        event.type === "item.updated" ? [[event.item.text, event.item.status] as const] : [],
      ),
    );
    expect(Object.fromEntries(last)).toEqual({
      ok: "completed",
      broken: "failed",
      stopped: "failed",
      silent: "completed",
    });
    await session.close();
  });

  it("shows a child session as a subagent card with its own tool calls nested under it", async () => {
    const { adapter, agent, sent } = scriptedAgent(
      (message) => {
        switch (message.method) {
          case "initialize":
            return { protocolVersion: 1 };
          case "session/new":
            return { sessionId: "s1" };
          case "session/prompt":
            return undefined;
          default:
            return null;
        }
      },
      { subagents: true },
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(
      sent.find((m) => m.method === "initialize")?.params.clientCapabilities.subagents,
    ).toEqual({});
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    const child = "s1:subagent:t2";
    const grandchild = "s1:subagent:t3";
    const onSession = (sessionId: string, update: unknown) =>
      agent.reply({ method: "session/update", params: { sessionId, update } });
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    agent.notify({
      sessionUpdate: "subagent_update",
      sessionId: child,
      title: "explorer",
      description: "Look around the repo",
      capabilities: {},
    });
    onSession(child, {
      sessionUpdate: "subagent_update",
      sessionId: child,
      state: { state: "running" },
    });
    onSession(child, {
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "ls",
      kind: "execute",
      status: "in_progress",
    });
    // 子 agent 自己的文字不进主回复
    onSession(child, {
      sessionUpdate: "agent_message_chunk",
      messageId: "m",
      content: { type: "text", text: "child says" },
    });
    onSession(child, { sessionUpdate: "subagent_update", sessionId: grandchild, title: "helper" });
    onSession(child, {
      sessionUpdate: "subagent_update",
      sessionId: child,
      state: { state: "idle" },
    });
    await flush();
    const tools = events.flatMap((event) =>
      event.type === "item.updated" && event.item.tool !== null
        ? [
            {
              key: event.nativeKey,
              status: event.item.status,
              text: event.item.text,
              tool: event.item.tool,
            },
          ]
        : [],
    );
    expect(tools).toEqual([
      {
        key: `t:sa:${child}`,
        status: "running",
        text: "explorer",
        tool: { kind: "think", nativeId: `sa:${child}`, subagent: true },
      },
      {
        key: `t:sa:${child}`,
        status: "running",
        text: "explorer",
        tool: { kind: "think", nativeId: `sa:${child}`, subagent: true },
      },
      {
        key: "t:c1",
        status: "running",
        text: "ls",
        tool: { kind: "execute", nativeId: "c1", parentId: `sa:${child}` },
      },
      {
        key: `t:sa:${grandchild}`,
        status: "running",
        text: "helper",
        tool: {
          kind: "think",
          nativeId: `sa:${grandchild}`,
          subagent: true,
          parentId: `sa:${child}`,
        },
      },
      {
        key: `t:sa:${child}`,
        status: "completed",
        text: "explorer",
        tool: { kind: "think", nativeId: `sa:${child}`, subagent: true },
      },
    ]);
    expect(events.some((event) => event.type === "item.delta")).toBe(false);
    await session.close();
  });
});

describe("AcpSession plan updates", () => {
  it("declares plan only when asked, streams a Markdown plan as a reply and maps item plans", async () => {
    const make = (planUpdates: boolean) =>
      scriptedAgent(
        (message) => {
          switch (message.method) {
            case "initialize":
              return { protocolVersion: 1 };
            case "session/new":
              return { sessionId: "s1" };
            case "session/prompt":
              return undefined;
            default:
              return null;
          }
        },
        { planUpdates },
      );
    const off = make(false);
    await off.adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(
      off.sent.find((m) => m.method === "initialize")?.params.clientCapabilities,
    ).not.toHaveProperty("plan");
    const { adapter, sent, agent } = make(true);
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(sent.find((m) => m.method === "initialize")?.params.clientCapabilities.plan).toEqual({});
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "plan it" });
    await flush();
    const entries = [{ content: "Read code", priority: "medium", status: "in_progress" }];
    agent.notify({
      sessionUpdate: "plan_update",
      plan: { type: "items", planId: "codex-structured-plan", entries },
    });
    agent.notify({
      sessionUpdate: "plan_update",
      plan: { type: "markdown", planId: "item-1", content: "# Plan\n" },
    });
    agent.notify({
      sessionUpdate: "plan_update",
      plan: { type: "markdown", planId: "item-1", content: "# Plan\n\n1. Do it" },
    });
    agent.notify({ sessionUpdate: "plan_removed", planId: "item-1" });
    agent.notify({ sessionUpdate: "plan_removed", planId: "codex-structured-plan" });
    await flush();
    expect(
      events.filter((event) => event.type === "plan.updated" || event.type === "item.updated"),
    ).toEqual([
      { type: "plan.updated", runId: "r1", nativeKey: "plan", entries },
      {
        type: "item.updated",
        runId: "r1",
        nativeKey: "pm:item-1",
        item: { type: "assistant_message", status: "running", text: "# Plan\n", tool: null },
      },
      {
        type: "item.updated",
        runId: "r1",
        nativeKey: "pm:item-1",
        item: {
          type: "assistant_message",
          status: "running",
          text: "# Plan\n\n1. Do it",
          tool: null,
        },
      },
      { type: "plan.updated", runId: "r1", nativeKey: "plan", entries: [] },
    ]);
    await session.close();
  });

  it("turns Antigravity's update_steps into the to-do list and its review artifact into a proposed plan", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "plan it" });
    await flush();
    // 形状取自 Antigravity 1.6.1 的实测
    const steps = {
      steps: [
        { status: "done", title: "Read hello.txt" },
        { status: "in_progress", title: "Create upper.txt" },
        { status: "pending", title: "Run ls -la" },
      ],
    };
    const step = { toolCallId: "c1", name: "update_steps", kind: "other", rawInput: steps };
    agent.notify({ sessionUpdate: "tool_call", ...step, status: "in_progress" });
    agent.notify({ sessionUpdate: "tool_call_update", ...step, status: "completed" });
    const plan = {
      ArtifactMetadata: { RequestFeedback: true, Summary: "Plan", UserFacing: true },
      Content: "# Add README.md\n",
      Overwrite: true,
      Path: "/home/u/.gemini/antigravity-cli/brain/s1/implementation_plan.md",
    };
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "c2",
      name: "write_file",
      kind: "edit",
      title: "File implementation_plan.md",
      status: "in_progress",
      rawInput: plan,
    });
    await flush();
    const entries = [
      { content: "Read hello.txt", priority: "medium", status: "completed" },
      { content: "Create upper.txt", priority: "medium", status: "in_progress" },
      { content: "Run ls -la", priority: "medium", status: "pending" },
    ];
    expect(events.filter((event) => event.type === "plan.updated")).toEqual([
      { type: "plan.updated", runId: "r1", nativeKey: "plan", entries },
      { type: "plan.updated", runId: "r1", nativeKey: "plan", entries },
    ]);
    const items = events.flatMap((event) => (event.type === "item.updated" ? [event] : []));
    expect(items.map((event) => event.nativeKey)).toEqual(["t:c2"]);
    expect(items[0]?.item).toMatchObject({ type: "tool_call", proposedPlan: "# Add README.md" });
    await session.close();
  });
});

describe("AcpSession omp manual compaction", () => {
  const compactingAgent = (reply: string) =>
    scriptedAgent((message, a) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          a.notify({
            sessionUpdate: "available_commands_update",
            availableCommands: [
              {
                name: "compact",
                input: { hint: "[remote|snapcompact|handoff|shake|smolscan|soft] [focus]" },
              },
            ],
          });
          return { sessionId: "s1" };
        case "session/prompt":
          a.notify({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: reply },
          });
          return { stopReason: "end_turn" };
        default:
          return null;
      }
    });

  it("turns omp's reply into the compaction's outcome", async () => {
    const { adapter, sent } = compactingAgent("Compacted. Tokens: 30000 -> 5000 (saved 25000).");
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.compact!({ runId: "r1", instructions: "soft tone" });
    await flush();
    expect(sent.find((m) => m.method === "session/prompt")?.params.prompt[0].text).toBe(
      "/compact Focus: soft tone",
    );
    expect(events.filter((event) => event.type === "compaction.updated")).toEqual([
      {
        type: "compaction.updated",
        runId: "r1",
        nativeKey: "c:reply",
        status: "completed",
        trigger: "manual",
        tokensBefore: 30_000,
        tokensAfter: 5000,
      },
    ]);
    // 成功的那句只是重复卡片上的数
    expect(events.some((event) => event.type === "item.delta")).toBe(false);
  });

  it("marks a compaction that did not happen and keeps omp's reason", async () => {
    const { adapter } = compactingAgent("Nothing to compact (session too small)");
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.compact!({ runId: "r1" });
    await flush();
    expect(events.find((event) => event.type === "compaction.updated")).toMatchObject({
      status: "cancelled",
      error: "Nothing to compact (session too small)",
    });
    expect(events.find((event) => event.type === "item.delta")).toMatchObject({
      text: "Nothing to compact (session too small)",
    });
  });

  it("leaves ordinary turns alone", async () => {
    const { adapter } = compactingAgent("Compacted.");
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    expect(events.some((event) => event.type === "compaction.updated")).toBe(false);
  });
});

describe("AcpSession preamble", () => {
  it("shows what the agent said before the first turn as notices in that turn, once", async () => {
    const { adapter, agent } = scriptedAgent((message, a) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
        case "session/load":
          // 回放的历史不是开场白
          a.notify({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "old reply" },
          });
          return {};
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp", resume: "s1" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    // omp 在会话建好后约 50ms 才说 MCP 连不上
    agent.notify({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: 'MCP server "zulv" failed to connect: ' },
      messageId: "m1",
    });
    agent.notify({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "refused." },
      messageId: "m1",
    });
    await flush();
    expect(events.some((event) => event.type === "notice.added")).toBe(false);
    session.startTurn({ runId: "r1", text: "hi" });
    session.interruptTurn();
    await flush();
    expect(events.filter((event) => event.type === "notice.added")).toEqual([
      { type: "notice.added", runId: "r1", text: 'MCP server "zulv" failed to connect: refused.' },
    ]);
  });
});

describe("AcpSession notices", () => {
  it("shows Claude's notices in the turn, and the ones before the first turn when it starts", async () => {
    const { adapter, agent } = scriptedAgent((message) => {
      switch (message.method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId: "s1" };
        case "session/prompt":
          return undefined;
        default:
          return null;
      }
    });
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    agent.notify({
      sessionUpdate: "notice",
      severity: "warning",
      title: 'MCP server "zulv" failed to start',
      description: "Its tools are unavailable in this session.",
    });
    await flush();
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } });
    agent.notify({
      sessionUpdate: "notice",
      severity: "warning",
      title: "Model fallback.",
      description: "Retried with sonnet.",
    });
    agent.notify({ sessionUpdate: "notice", severity: "info", title: "  " });
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "b" } });
    await flush();
    expect(
      events.flatMap((event) =>
        event.type === "notice.added"
          ? [["notice", event.text]]
          : event.type === "item.delta"
            ? [[event.nativeKey, event.text]]
            : [],
      ),
    ).toEqual([
      ["notice", 'MCP server "zulv" failed to start: Its tools are unavailable in this session.'],
      ["a:1", "a"],
      ["notice", "Model fallback. Retried with sonnet."],
      ["a:2", "b"],
    ]);
    await session.close();
  });
});

describe("AcpSession omp context report", () => {
  it("probes /context and parses omp's plain text", async () => {
    const { adapter } = scriptedAgent(
      (message, a) => {
        switch (message.method) {
          case "initialize":
            return { protocolVersion: 1 };
          case "session/new":
            return { sessionId: "s1" };
          case "session/prompt":
            a.notify({
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: "Context window: 1000 tokens (30% used)\n  Messages         [██░░] 30%  300 tokens\n  Free             [░░░░] 70%  700 tokens",
              },
            });
            return { stopReason: "end_turn" };
          default:
            return null;
        }
      },
      { contextInspect: "omp-text" },
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    expect(await session.inspectContext!()).toEqual({
      categories: [{ key: "messages", label: "Messages", tokens: 300 }],
      used: 300,
      size: 1000,
      free: 700,
    });
  });
});

describe("AcpSession native branching (session cursors)", () => {
  const fork = { fork: {} };
  const claudeInit = {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { resume: {}, fork: {}, close: {} },
    },
  };
  const methods = (sent: Message[]) =>
    sent.flatMap((m) => (m.method === undefined || m.id === undefined ? [] : [m.method]));

  it("declares cursors only when enabled, and reloads with a replay so every turn gets a cursor", async () => {
    const script = (message: Message) =>
      message.method === "initialize"
        ? claudeInit
        : message.method === "session/new"
          ? { sessionId: "s1" }
          : message.method === "session/load" || message.method === "session/resume"
            ? {}
            : null;
    const off = scriptedAgent(script);
    expect(off.adapter.capabilities.branching).toBeUndefined();
    await off.adapter.openSession({ threadId: "t", cwd: "/tmp", resume: "s1" });
    expect(methods(off.sent)).toContain("session/resume");

    const on = scriptedAgent(script, { branching: true });
    expect(on.adapter.capabilities.branching).toBe(true);
    await on.adapter.openSession({ threadId: "t", cwd: "/tmp", resume: "s1" });
    expect(
      on.sent.find((m) => m.method === "initialize")?.params.clientCapabilities.session,
    ).toEqual({ compaction: {}, notices: {}, cursors: {}, rewind: {} });
    expect(methods(on.sent)).toContain("session/load");
    expect(methods(on.sent)).not.toContain("session/resume");
  });

  it("anchors the turn at the cursor reported before any output, not the end cursor", async () => {
    const { adapter, agent } = scriptedAgent(
      (message) =>
        message.method === "initialize"
          ? claudeInit
          : message.method === "session/new"
            ? { sessionId: "s1" }
            : message.method === "session/prompt"
              ? undefined
              : null,
      { branching: true },
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "hi" });
    await flush();
    // 提示可能比游标先到(接回后第一个回合的 MCP 提示),不定锚点
    agent.notify({ sessionUpdate: "notice", severity: "warning", title: "MCP server failed" });
    agent.notify({ sessionUpdate: "cursor_update", cursorId: "c-before", capabilities: fork });
    agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
    agent.notify({ sessionUpdate: "cursor_update", cursorId: "c-end", capabilities: fork });
    await flush();
    expect(events.filter((event) => event.type === "turn.anchor")).toEqual([
      { type: "turn.anchor", runId: "r1", anchor: "c-before" },
    ]);
    await session.close();
  });

  it("only trusts a lone cursor of a turn without output when it can rewind", async () => {
    let turn = 0;
    const { adapter, agent } = scriptedAgent(
      (message, a) => {
        if (message.method === "initialize") return claudeInit;
        if (message.method === "session/new") return { sessionId: "s1" };
        if (message.method !== "session/prompt") return null;
        turn += 1;
        // 1:只有一个游标、没有输出 → 分不清;2:两个游标 → 第一个;3:能 rewind 的 → 直接用
        if (turn === 1)
          a.notify({ sessionUpdate: "cursor_update", cursorId: "x1", capabilities: fork });
        if (turn === 2) {
          a.notify({ sessionUpdate: "cursor_update", cursorId: "b2", capabilities: fork });
          a.notify({ sessionUpdate: "cursor_update", cursorId: "e2", capabilities: fork });
        }
        if (turn === 3)
          a.notify({
            sessionUpdate: "cursor_update",
            cursorId: "b3",
            capabilities: { fork: {}, rewind: {} },
          });
        return { stopReason: "end_turn" };
      },
      { branching: true },
    );
    const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    for (const runId of ["r1", "r2", "r3"]) {
      session.startTurn({ runId, text: "hi" });
      await flush();
    }
    // 回合外的游标(回放、截断后收回的)不算
    agent.notify({ sessionUpdate: "cursor_update", cursorId: "late", capabilities: fork });
    await flush();
    expect(events.filter((event) => event.type === "turn.anchor")).toEqual([
      { type: "turn.anchor", runId: "r2", anchor: "b2" },
      { type: "turn.anchor", runId: "r3", anchor: "b3" },
    ]);
    await session.close();
  });

  it("rewinds in place after reloading the session", async () => {
    const { adapter, sent } = scriptedAgent(
      (message) =>
        message.method === "initialize"
          ? claudeInit
          : message.method === "session/load" || message.method === "session/rewind"
            ? {}
            : null,
      { branching: true },
    );
    const session = await adapter.openSession({
      threadId: "t",
      cwd: "/tmp",
      resume: "s1",
      branch: { before: "c2" },
    });
    expect(session.nativeSessionId).toBe("s1");
    expect(session.resumed).toBe(true);
    expect(methods(sent).slice(0, 3)).toEqual(["initialize", "session/load", "session/rewind"]);
    expect(sent.find((m) => m.method === "session/rewind")?.params).toEqual({
      sessionId: "s1",
      cursorId: "c2",
    });
    await session.close();
  });

  const reply = (message: Message) => {
    switch (message.method) {
      case "initialize":
        return claudeInit;
      case "session/load":
        return {};
      case "session/fork":
        return { sessionId: "s2" };
      case "session/new":
        return { sessionId: "fresh" };
      case "session/close":
        return {};
      default:
        return null;
    }
  };

  it("forks at the cursor when the agent cannot rewind", async () => {
    // claude-agent-acp 0.118 之前没有 session/rewind
    const old = scriptedAgent(
      (message) => {
        if (message.method !== "session/rewind") return reply(message);
        throw new Error("method not found");
      },
      { branching: true },
    );
    const forked = await old.adapter.openSession({
      threadId: "t",
      cwd: "/tmp",
      resume: "s1",
      branch: { before: "c2" },
    });
    expect(forked.nativeSessionId).toBe("s2");
    expect(forked.resumed).toBe(true);
    expect(old.sent.find((m) => m.method === "session/fork")?.params).toMatchObject({
      sessionId: "s1",
      cursorId: "c2",
    });
    expect(
      old.sent.filter((m) => m.method === "session/load").map((m) => m.params.sessionId),
    ).toEqual(["s1", "s2"]);
    expect(methods(old.sent)).toContain("session/close");
    await forked.close();
  });

  it("copies the whole session for a new thread", async () => {
    const copy = scriptedAgent(reply, { branching: true });
    const copied = await copy.adapter.openSession({
      threadId: "t2",
      cwd: "/tmp",
      branch: { from: "s1" },
    });
    expect(copied.nativeSessionId).toBe("s2");
    expect(copy.sent.find((m) => m.method === "session/fork")?.params).not.toHaveProperty(
      "cursorId",
    );
    await copied.close();
  });

  it("opens a new session when it cannot branch, never the old one", async () => {
    const failing = scriptedAgent(
      (message) => {
        if (message.method === "session/rewind" || message.method === "session/fork")
          throw new Error("invalid cursor");
        return reply(message);
      },
      { branching: true },
    );
    const fresh = await failing.adapter.openSession({
      threadId: "t",
      cwd: "/tmp",
      resume: "s1",
      branch: { before: "stale" },
    });
    expect(fresh.nativeSessionId).toBe("fresh");
    expect(fresh.resumed).toBe(false);
    expect(methods(failing.sent)).not.toContain("session/resume");
    await fresh.close();
  });

  it("copies whole sessions without declaring cursors when the agent can only fork (opencode)", async () => {
    const forkOnly = () =>
      scriptedAgent((message) => (message.method === "session/resume" ? {} : reply(message)), {
        branching: "fork",
      });
    const copy = forkOnly();
    expect(copy.adapter.capabilities.branching).toBe(true);
    const copied = await copy.adapter.openSession({
      threadId: "t2",
      cwd: "/tmp",
      branch: { from: "s1" },
    });
    expect(copied.nativeSessionId).toBe("s2");
    expect(copied.resumed).toBe(true);
    expect(
      copy.sent.find((m) => m.method === "initialize")?.params.clientCapabilities.session,
    ).toEqual({ compaction: {}, notices: {} });
    expect(copy.sent.find((m) => m.method === "session/fork")?.params).toEqual({
      sessionId: "s1",
      cwd: "/tmp",
      mcpServers: [],
    });
    await copied.close();

    // 接回照旧用 session/resume,不为游标回放历史
    const resumed = forkOnly();
    await resumed.adapter.openSession({ threadId: "t", cwd: "/tmp", resume: "s1" });
    expect(methods(resumed.sent)).toContain("session/resume");
    expect(methods(resumed.sent)).not.toContain("session/load");
  });
});

describe("AcpSession grok image file results", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const grokAgent = (imageFileResults?: { roots?: ReadonlyArray<string> }) =>
    scriptedAgent(
      (message) => {
        switch (message.method) {
          case "initialize":
            return { protocolVersion: 1 };
          case "session/new":
            return { sessionId: "s1" };
          case "session/prompt":
            return undefined;
          default:
            return null;
        }
      },
      imageFileResults === undefined ? {} : { imageFileResults },
    );
  // grok 2.0.25 录制的线格式:结果在 rawOutput 里是 ImageGen 对象,content 反而没有
  const imageResult = (path: string) => ({
    sessionUpdate: "tool_call_update",
    toolCallId: "ig-1",
    status: "completed",
    rawInput: { variant: "ImageGen", prompt: "a pelican" },
    rawOutput: { type: "ImageGen", path, filename: "pelican.png", session_folder: "" },
  });
  const startGrokTurn = async (adapter: ReturnType<typeof grokAgent>["adapter"], cwd: string) => {
    const session = await adapter.openSession({ threadId: "t", cwd });
    const events: AdapterEvent[] = [];
    session.onEvent((event) => events.push(event));
    session.startTurn({ runId: "r1", text: "draw" });
    await flush();
    return { session, events };
  };

  it("生图结果只回落盘路径时自己读文件发 item.image,同样的更新不重复发", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-acp-grok-image-"));
    writeFileSync(join(dir, "pelican.png"), PNG);
    const { adapter, agent } = grokAgent({ roots: [dir] });
    const { session, events } = await startGrokTurn(adapter, dir);
    agent.notify({
      sessionUpdate: "tool_call",
      toolCallId: "ig-1",
      kind: "other",
      title: "Generate image",
      status: "in_progress",
    });
    agent.notify(imageResult(join(dir, "pelican.png")));
    await flush();
    expect(events.filter((event) => event.type === "item.image")).toEqual([
      {
        type: "item.image",
        runId: "r1",
        nativeKey: "i:t:ig-1:f:0",
        mimeType: "image/png",
        data: PNG.toString("base64"),
      },
    ]);
    agent.notify(imageResult(join(dir, "pelican.png")));
    await flush();
    expect(events.filter((event) => event.type === "item.image")).toHaveLength(1);
    await session.close();
  });

  it("结果走 content 里的 JSON 文本块时也认(防治 grok 以后改走这条路)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-acp-grok-image-"));
    writeFileSync(join(dir, "pelican.png"), PNG);
    const { adapter, agent } = grokAgent({ roots: [dir] });
    const { session, events } = await startGrokTurn(adapter, dir);
    agent.notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "ig-1",
      status: "completed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: JSON.stringify({
              type: "ImageGen",
              path: join(dir, "pelican.png"),
              filename: "pelican.png",
            }),
          },
        },
      ],
    });
    await flush();
    expect(events.filter((event) => event.type === "item.image")).toHaveLength(1);
    await session.close();
  });

  it("选项没打开时同样的结果不发 item.image", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-acp-grok-image-"));
    writeFileSync(join(dir, "pelican.png"), PNG);
    const { adapter, agent } = grokAgent();
    const { session, events } = await startGrokTurn(adapter, dir);
    agent.notify(imageResult(join(dir, "pelican.png")));
    await flush();
    expect(events.filter((event) => event.type === "item.image")).toEqual([]);
    await session.close();
  });

  it("路径在允许目录外、文件不是图片或不存在时都不发", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-acp-grok-image-"));
    const outside = mkdtempSync(join(tmpdir(), "zulv-acp-grok-image-out-"));
    writeFileSync(join(outside, "secret.png"), PNG);
    writeFileSync(join(dir, "notes.txt"), "not an image");
    const { adapter, agent } = grokAgent({ roots: [dir] });
    const { session, events } = await startGrokTurn(adapter, dir);
    agent.notify(imageResult(join(outside, "secret.png")));
    agent.notify(imageResult(join(dir, "notes.txt")));
    agent.notify(imageResult(join(dir, "missing.png")));
    await flush();
    expect(events.filter((event) => event.type === "item.image")).toEqual([]);
    await session.close();
  });
});
