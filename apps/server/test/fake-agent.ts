import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

// 不花钱的 ACP agent。按提示词里的关键字触发场景:
//   think  先发几块 agent_thought_chunk 再发正文
//   write  请求权限后写 a.txt(批准则 completed,拒绝则 failed)
//   edit   在 cwd 里改 existing.txt、建 created.txt 和 ignored.log、删 delete-me.txt
//   hang   收到 session/cancel 也不结束
//   crash  流式到一半 process.exit(1)
//   long   连续输出几千块
//   mcp-tools / mcp-threads / mcp-send  通过收到的 mcpServers 调用 ADE 的 MCP(列工具 / list_threads / send_message),把结果当作回复
// 模型:session/new 的响应里带 category 为 model 的配置项(fake-fast 默认、fake-smart),回复前缀里带当前模型(非默认时);
//   session/set_config_option 切换,收到不认识的值报错;--legacy-models 改用旧的 `models` 状态加 session/set_model;--no-models 什么都不声明。
// 命令行参数:--mcp-http 声明支持 HTTP 的 MCP;--no-load 不声明 loadSession;--fail-load 声明了但 session/load 报错;
//   --auth-required 没登录:session/new 报 -32000(auth_required),initialize 里带 authMethods;
//   --no-init 不回应 initialize(模拟起不来)。initialize 总是带 agentInfo(版本 9.9.9)。
// 接回旧会话(session/load)后,回复前缀变成 "echo[resumed]:"。

interface RpcMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, any>;
  readonly result?: any;
}

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let nextId = 1000;
const pending = new Map<number, (result: any) => void>();
let cancelled = false;
let cwd = process.cwd();
let resumed = false;
const mcpHttp = process.argv.includes("--mcp-http");
let mcpServers: Array<{ url: string; headers: Array<{ name: string; value: string }> }> = [];

async function callMcp(method: string, params: unknown) {
  const server = mcpServers[0];
  if (server === undefined) return "no mcp server was given";
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return `${response.status} ${await response.text()}`;
}
const noLoad = process.argv.includes("--no-load");
const authRequired = process.argv.includes("--auth-required");
const noInit = process.argv.includes("--no-init");
const noModels = process.argv.includes("--no-models");
const legacyModels = process.argv.includes("--legacy-models");
const MODELS = [
  { value: "fake-fast", name: "Fake Fast", description: "cheap" },
  { value: "fake-smart", name: "Fake Smart" },
];
let model = MODELS[0]!.value;
const modelSetup = () =>
  noModels
    ? {}
    : legacyModels
      ? {
          models: {
            currentModelId: model,
            availableModels: MODELS.map(({ value, name, description }) => ({
              modelId: value,
              name,
              ...(description === undefined ? {} : { description }),
            })),
          },
        }
      : {
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: model,
              options: MODELS,
            },
          ],
        };
const failLoad = process.argv.includes("--fail-load");

const update = (sessionId: string, value: unknown) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
const message = (sessionId: string, text: string) =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const thought = (sessionId: string, text: string) =>
  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
const finish = (id: number, stopReason: string) =>
  send({ jsonrpc: "2.0", id, result: { stopReason } });

async function prompt(id: number, sessionId: string, text: string) {
  cancelled = false;
  // 关键字只看用户这次说的话:交接上下文(context handoff)里的旧消息不再触发场景
  const lower = text.slice(text.lastIndexOf("User message:\n") + 1).toLowerCase();

  if (lower.includes("think")) {
    for (const part of ["hmm ", "let me ", "see "]) {
      thought(sessionId, part);
      await sleep(5);
    }
  }
  if (lower.includes("long")) {
    for (let index = 0; index < 3000; index += 1) {
      message(sessionId, "x");
      if (index % 200 === 0) await sleep(1);
    }
    return finish(id, "end_turn");
  }

  if (lower.includes("mcp-tools") || lower.includes("mcp-threads") || lower.includes("mcp-send")) {
    const result = lower.includes("mcp-tools")
      ? await callMcp("tools/list", {})
      : lower.includes("mcp-threads")
        ? await callMcp("tools/call", { name: "list_threads", arguments: {} })
        : await callMcp("tools/call", {
            name: "send_message",
            arguments: { threadId: "x", text: "hi" },
          });
    message(sessionId, `MCP>${result}<MCP`);
    return finish(id, "end_turn");
  }

  const tag = model === MODELS[0]!.value ? "" : `[${model}]`;
  const words = `echo${resumed ? "[resumed]" : ""}${tag}: ${text}`.split(" ");
  for (const [index, word] of words.entries()) {
    if (cancelled && !lower.includes("hang")) return finish(id, "cancelled");
    message(sessionId, `${word} `);
    if (lower.includes("crash") && index === 1) process.exit(1);
    await sleep(20);
  }
  if (lower.includes("hang")) return new Promise<void>(() => {});

  if (lower.includes("edit")) {
    appendFileSync(join(cwd, "existing.txt"), "changed\n");
    writeFileSync(join(cwd, "created.txt"), "new\n");
    writeFileSync(join(cwd, "ignored.log"), "ignored\n");
    rmSync(join(cwd, "delete-me.txt"), { force: true });
  }

  if (lower.includes("write")) {
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tc1",
      title: "Write a.txt",
      kind: "edit",
      status: "pending",
    });
    const requestId = nextId++;
    const response = await new Promise<any>((resolve) => {
      pending.set(requestId, resolve);
      send({
        jsonrpc: "2.0",
        id: requestId,
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "tc1" },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      });
    });
    if (response?.outcome?.outcome === "cancelled") return finish(id, "cancelled");
    const allowed =
      response?.outcome?.outcome === "selected" && response.outcome.optionId === "allow";
    if (allowed) writeFileSync(join(cwd, "a.txt"), "written\n");
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc1",
      status: allowed ? "completed" : "failed",
    });
  }
  return finish(id, "end_turn");
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line) as RpcMessage;
  if (request.method === "initialize") {
    if (noInit) return;
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "fake-agent", version: "9.9.9" },
        ...(authRequired ? { authMethods: [{ id: "fake-login", name: "Fake login" }] } : {}),
        agentCapabilities: {
          loadSession: !noLoad,
          mcpCapabilities: { http: mcpHttp },
          sessionCapabilities: { delete: {} },
        },
      },
    });
  } else if (request.method === "session/load") {
    if (failLoad) {
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "unknown session" } });
    } else {
      cwd = String(request.params?.cwd ?? cwd);
      mcpServers = request.params?.mcpServers ?? [];
      resumed = true;
      // 真实 agent 会先把历史当作通知回放;客户端必须忽略它们
      message(String(request.params?.sessionId), "OLD HISTORY ");
      send({ jsonrpc: "2.0", id: request.id, result: null });
    }
  } else if (request.method === "session/new" && authRequired) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      error: { code: -32000, message: "Authentication required" },
    });
  } else if (request.method === "session/new") {
    cwd = String(request.params?.cwd ?? cwd);
    mcpServers = request.params?.mcpServers ?? [];
    send({ jsonrpc: "2.0", id: request.id, result: { sessionId: "s1", ...modelSetup() } });
  } else if (
    request.method === "session/set_config_option" ||
    request.method === "session/set_model"
  ) {
    const value = String(request.params?.value ?? request.params?.modelId);
    if (noModels) {
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "no models" } });
    } else if (!MODELS.some((candidate) => candidate.value === value)) {
      send({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32602, message: `unknown model ${value}` },
      });
    } else {
      model = value;
      send({ jsonrpc: "2.0", id: request.id, result: modelSetup() });
    }
  } else if (request.method === "session/delete") {
    send({ jsonrpc: "2.0", id: request.id, result: {} });
  } else if (request.method === "session/prompt") {
    void prompt(
      request.id as number,
      String(request.params?.sessionId),
      String(request.params?.prompt?.[0]?.text ?? ""),
    );
  } else if (request.method === "session/cancel") {
    cancelled = true;
  } else if (request.id !== undefined && pending.has(request.id)) {
    pending.get(request.id)?.(request.result);
    pending.delete(request.id);
  }
});
