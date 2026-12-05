import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { AcpConnection } from "./spike/drive-agent.ts";
import { fileURLToPath } from "node:url";

interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
}
interface Thread {
  id: string;
  messages: Message[];
  title: string;
  running: boolean;
  connection?: AcpConnection;
  sessionId?: string;
  currentAssistantMessageId?: string;
}
type ClientMessage =
  | {
      type: "create-thread";
    }
  | { type: "open"; threadId: string }
  | { type: "send"; threadId: string; text: string }
  | { type: "stop"; threadId: string };

const threads = new Map<string, Thread>();
const subscriptions = new Map<WebSocket, Set<string>>();

function listThreads() {
  return [...threads.values()].map((item) => ({
    id: item.id,
    title: item.title,
  }));
}
function send(socket: WebSocket, message: unknown) {
  socket.send(JSON.stringify(message));
}

function broadcastThreadList() {
  const payload = JSON.stringify({
    type: "thread-list",
    threads: listThreads(),
  });

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

function broadcastToThread(threadId: string, message: unknown) {
  const payload = JSON.stringify(message);

  for (const [client, threadIds] of subscriptions) {
    if (threadIds.has(threadId) && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

const agentPath =
  process.env.ACP_AGENT_PATH ??
  fileURLToPath(
    new URL(
      "../../../../Dispatch/apps/server/scripts/dev-replay-agent.ts",
      import.meta.url,
    ),
  );
async function ensureAgent(thread: Thread) {
  if (thread.connection !== undefined && thread.sessionId !== undefined) {
    return;
  }

  const connection = new AcpConnection(agentPath);
  thread.connection = connection;

  connection.onNotification((message) => {
    if (message.method !== "session/update") return;

    const params = message.params as
      | {
          update?: {
            sessionUpdate?: string;
            content?: { type?: string; text?: string };
          };
        }
      | undefined;

    const update = params?.update;

    if (update?.sessionUpdate !== "agent_message_chunk") return;
    if (update.content?.type !== "text") return;
    if (typeof update.content.text !== "string") return;

    const assistantMessageId = thread.currentAssistantMessageId;
    if (assistantMessageId === undefined) return;

    const assistantMessage = thread.messages.find(
      (item) => item.id === assistantMessageId,
    );
    if (assistantMessage === undefined) return;

    assistantMessage.text += update.content.text;

    broadcastToThread(thread.id, {
      type: "delta",
      threadId: thread.id,
      messageId: assistantMessage.id,
      text: update.content.text,
    });
  });

  await connection.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
  });

  const session = await connection.request<{ sessionId: string }>(
    "session/new",
    {
      cwd: process.cwd(),
      mcpServers: [],
    },
  );

  thread.sessionId = session.sessionId;

  await connection.request("session/set_model", {
    sessionId: session.sessionId,
    modelId: "bench-stream",
  });
}

const app = createServer(async (req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  const html = new URL("./template.html", import.meta.url);
  if (req.url !== "/") {
    res.statusCode = 404;
    res.end("Not Found");
    return;
  }
  res.end(await readFile(html, "utf-8"));
});

const wss = new WebSocketServer({ noServer: true });

app.listen(3002, "127.0.0.1", () => {
  console.log("http://localhost:3002/");
});

app.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit("connection", ws, request);
  });
});

wss.on("connection", (socket) => {
  subscriptions.set(socket, new Set());

  send(socket, {
    type: "thread-list",
    threads: listThreads(),
  });

  socket.on("message", async (data) => {
    const msg = JSON.parse(data.toString()) as ClientMessage;

    if (msg.type === "create-thread") {
      const thread: Thread = {
        id: randomUUID(),
        title: "New Thread",
        messages: [],
        running: false,
      };
      threads.set(thread.id, thread);
      broadcastThreadList();
    }
    if (msg.type === "open") {
      const thread = threads.get(msg.threadId);

      if (thread === undefined) {
        send(socket, {
          type: "error",
          message: "Thread not found",
        });
        return;
      }

      subscriptions.get(socket)?.add(thread.id);
      send(socket, {
        type: "history",
        threadId: thread.id,
        messages: thread.messages,
      });
    }

    if (msg.type === "send") {
      const thread = threads.get(msg.threadId);

      if (thread === undefined) {
        send(socket, { type: "error", message: "Thread not found" });
        return;
      }

      if (thread.running) {
        send(socket, { type: "error", message: "Thread is already running" });
        return;
      }

      const userMessage: Message = {
        id: randomUUID(),
        role: "user",
        text: msg.text,
      };

      const assistantMessage: Message = {
        id: randomUUID(),
        role: "assistant",
        text: "",
      };

      thread.messages.push(userMessage, assistantMessage);
      thread.currentAssistantMessageId = assistantMessage.id;
      thread.running = true;

      broadcastToThread(thread.id, {
        type: "history",
        threadId: thread.id,
        messages: thread.messages,
      });

      try {
        await ensureAgent(thread);

        const connection = thread.connection;
        const sessionId = thread.sessionId;

        if (connection === undefined || sessionId === undefined) {
          throw new Error("ACP agent is not ready");
        }

        const result = await connection.request<{ stopReason: string }>(
          "session/prompt",
          {
            sessionId,
            prompt: [{ type: "text", text: msg.text }],
          },
        );

        thread.running = false;
        delete thread.currentAssistantMessageId;

        broadcastToThread(thread.id, {
          type: "run-finished",
          threadId: thread.id,
          stopReason: result.stopReason,
        });
      } catch (error) {
        thread.running = false;
        delete thread.currentAssistantMessageId;

        broadcastToThread(thread.id, {
          type: "error",
          threadId: thread.id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (msg.type === "stop") {
      const thread = threads.get(msg.threadId);

      if (thread === undefined) {
        send(socket, { type: "error", message: "Thread not found" });
        return;
      }

      if (
        !thread.running ||
        thread.connection === undefined ||
        thread.sessionId === undefined
      ) {
        send(socket, { type: "error", message: "Thread is not running" });
        return;
      }

      thread.connection.notify("session/cancel", {
        sessionId: thread.sessionId,
      });
    }
  });

  socket.on("close", () => {
    subscriptions.delete(socket);
  });
});


let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const thread of threads.values()) {
    thread.connection?.close();
  }

  for (const client of wss.clients) {
    client.terminate();
  }

  subscriptions.clear();
  wss.close();

  app.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
