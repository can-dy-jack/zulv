import { PassThrough } from "node:stream";
import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import { describe, expect, it } from "vite-plus/test";
import { AUTONOMOUS_IDLE_GRACE_MS } from "./acpAutonomous.ts";
import { createAcpAdapter } from "./acpAdapter.ts";

type Message = { id?: number; method?: string; params?: any };

/** 内存里的脚本化 ACP agent;prompt 的响应由测试自己在合适的时刻发(`respond`)。 */
function scriptedAgent() {
  const toAgent = new PassThrough();
  const fromAgent = new PassThrough();
  const sent: Message[] = [];
  const send = (message: unknown) => fromAgent.write(`${JSON.stringify(message)}\n`);
  const agent = {
    notify: (update: unknown) =>
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } }),
    status: (type: "active" | "idle") =>
      agent.notify({
        sessionUpdate: "session_info_update",
        _meta: { codex: { threadStatus: { type, activeFlags: [] } } },
      }),
    text: (text: string) =>
      agent.notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }),
    respondToPrompt: () => {
      const prompt = sent.filter((m) => m.method === "session/prompt").at(-1)!;
      send({ jsonrpc: "2.0", id: prompt.id, result: { stopReason: "end_turn" } });
    },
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
      if (message.method === "initialize")
        send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1 } });
      else if (message.method === "session/new")
        send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s1" } });
      else if (message.method !== "session/prompt")
        send({ jsonrpc: "2.0", id: message.id, result: null });
    }
  });
  const adapter = createAcpAdapter({
    connect: () => ({ input: fromAgent, output: toAgent, close: () => fromAgent.end() }),
  });
  return { adapter, sent, agent };
}

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => tick(AUTONOMOUS_IDLE_GRACE_MS + 300);

async function open() {
  const { adapter, sent, agent } = scriptedAgent();
  const session = await adapter.openSession({ threadId: "t", cwd: "/tmp" });
  const events: AdapterEvent[] = [];
  session.onEvent((event) => events.push(event));
  const kinds = () =>
    events.flatMap((event) =>
      event.type === "turn.started"
        ? [`started:${event.origin}`]
        : event.type === "turn.terminal"
          ? [`terminal:${event.status}`]
          : event.type === "item.delta"
            ? [`delta:${event.text}`]
            : [],
    );
  return { session, sent, agent, events, kinds };
}

describe("agent-initiated turns (codex goal)", () => {
  it("prompt 之后 agent 自己续轮:idle → 响应 → active 开出一个自发回合,连续的回合合并成一个", async () => {
    const { session, agent, events, kinds } = await open();
    session.startTurn({ runId: "r1", text: "/goal go" });
    await tick();
    agent.status("active");
    agent.text("one");
    agent.status("idle");
    await tick();
    agent.respondToPrompt();
    await tick();
    expect(kinds()).toEqual(["delta:one", "terminal:completed"]);

    agent.status("active");
    await tick();
    const started = events.find((event) => event.type === "turn.started");
    expect(started).toMatchObject({ origin: "agent" });
    const autoRunId = (started as { runId: string }).runId;
    agent.text("two");
    // 回合之间的 idle → active 同一刻到:不收尾,仍是同一个 run
    agent.status("idle");
    agent.status("active");
    agent.text("three");
    await tick();
    expect(kinds()).toEqual([
      "delta:one",
      "terminal:completed",
      "started:agent",
      "delta:two",
      "delta:three",
    ]);
    expect(
      events.filter((event) => event.type === "item.delta").map((event) => (event as any).runId),
    ).toEqual(["r1", autoRunId, autoRunId]);

    agent.status("idle");
    await settle();
    expect(events.at(-1)).toEqual({
      type: "turn.terminal",
      runId: autoRunId,
      status: "completed",
      error: null,
    });
    await session.close();
  });

  it("active 先于 prompt 的响应到:不等响应,立刻交接给自发回合,迟到的响应不收尾它", async () => {
    const { session, agent, events, kinds } = await open();
    session.startTurn({ runId: "r1", text: "/goal go" });
    await tick();
    agent.status("active");
    agent.status("idle");
    agent.status("active");
    await tick();
    expect(kinds()).toEqual(["terminal:completed", "started:agent"]);
    agent.respondToPrompt();
    await tick();
    expect(kinds()).toEqual(["terminal:completed", "started:agent"]);
    agent.text("next");
    await tick();
    expect(events.at(-1)).toMatchObject({ type: "item.delta", text: "next" });
    await session.close();
  });

  it("prompt 的响应和续轮的 active、正文挤在同一个数据块里:正文记在自发回合上", async () => {
    const { session, agent, events, kinds } = await open();
    session.startTurn({ runId: "r1", text: "/goal go" });
    await tick();
    agent.status("active");
    agent.text("one");
    agent.status("idle");
    agent.respondToPrompt();
    agent.status("active");
    agent.text("two");
    await tick();
    expect(kinds()).toEqual(["delta:one", "terminal:completed", "started:agent", "delta:two"]);
    const started = events.find((event) => event.type === "turn.started") as { runId: string };
    expect(events.at(-1)).toMatchObject({ type: "item.delta", text: "two", runId: started.runId });
    await session.close();
  });

  it("普通 prompt 不会开出自发回合", async () => {
    const { session, agent, kinds } = await open();
    session.startTurn({ runId: "r1", text: "hi" });
    await tick();
    agent.status("active");
    agent.text("hello");
    agent.status("idle");
    agent.respondToPrompt();
    await settle();
    expect(kinds()).toEqual(["delta:hello", "terminal:completed"]);
    await session.close();
  });

  it("停止自发回合:发 session/cancel,idle 之后以 interrupted 收尾", async () => {
    const { session, sent, agent, events } = await open();
    agent.status("active");
    await tick();
    const started = events.find((event) => event.type === "turn.started") as { runId: string };
    agent.text("working");
    await tick();
    session.interruptTurn();
    await tick();
    expect(sent.some((m) => m.method === "session/cancel")).toBe(true);
    agent.status("idle");
    await settle();
    expect(events.at(-1)).toEqual({
      type: "turn.terminal",
      runId: started.runId,
      status: "interrupted",
      error: null,
    });
    await session.close();
  });

  it("自发回合没收尾时排队的消息开始:先结束自发回合,新回合照常发 prompt", async () => {
    const { session, sent, agent, events, kinds } = await open();
    agent.status("active");
    await tick();
    session.startTurn({ runId: "r2", text: "next question" });
    await tick();
    expect(kinds()).toEqual(["started:agent", "terminal:completed"]);
    expect(sent.filter((m) => m.method === "session/prompt")).toHaveLength(1);
    agent.text("answer");
    await tick();
    expect(events.at(-1)).toMatchObject({ type: "item.delta", runId: "r2" });
    await session.close();
  });

  it("关闭会话时没收尾的自发回合以 interrupted 收尾", async () => {
    const { session, agent, events } = await open();
    agent.status("active");
    await tick();
    await session.close();
    expect(events.at(-1)).toMatchObject({ type: "turn.terminal", status: "interrupted" });
  });
});
