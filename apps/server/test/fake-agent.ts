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
  const lower = text.toLowerCase();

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

  const words = `echo: ${text}`.split(" ");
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
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: { protocolVersion: 1, agentCapabilities: {} },
    });
  } else if (request.method === "session/new") {
    cwd = String(request.params?.cwd ?? cwd);
    send({ jsonrpc: "2.0", id: request.id, result: { sessionId: "s1" } });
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
