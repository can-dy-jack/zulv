import {
  ClientFrameFromJson,
  type Diagnostics,
  type ServerMode,
  ServerFrameFromJson,
  type ClientFrame,
  type RpcResults,
  type ServerFrame,
} from "@zulv/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { tokensEqual } from "./auth.ts";
import type { Core } from "./core.ts";
import { RpcError } from "./errors.ts";
import { isAllowedOrigin } from "./origin.ts";
import { getThread, listActiveRuns } from "./projection.ts";
import { addProject, getProject, listProjects } from "./projects.ts";
import { CommandRejected } from "./sink.ts";
import { createSubscriptions } from "./subscriptions.ts";
import { ensureWorktree, worktreeInfo } from "./worktree.ts";

const decodeFrame = Schema.decodeUnknownOption(ClientFrameFromJson);
const encodeFrame = Schema.encodeSync(ServerFrameFromJson);

/** 单个连接积压超过它就关闭:客户端会带着游标重连,比在服务端无限堆内存安全。 */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 5000;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_TERMINAL_INPUT = 64 * 1024;

export interface WsServerOptions {
  readonly core: Core;
  readonly token: string;
  readonly allowedOrigins: ReadonlySet<string>;
  readonly host?: string;
  readonly port: number;
  /** 开发时访问根路径跳转到 web UI。 */
  readonly devWebUrl?: string;
  /** dev 才开放诊断接口,并告知客户端显示诊断面板。默认 prod。 */
  readonly mode?: ServerMode;
  readonly provider?: { readonly id: string; readonly description: string };
  readonly helloTimeoutMs?: number;
  readonly maxBufferedBytes?: number;
}

function toRpcError(error: unknown): { code: RpcError["code"]; message: string } {
  if (error instanceof RpcError) return { code: error.code, message: error.message };
  if (error instanceof CommandRejected) return { code: "rejected", message: error.message };
  console.error("rpc handler failed", error);
  return { code: "internal", message: "Internal error." };
}

export async function startWsServer(options: WsServerOptions) {
  const { core, token, allowedOrigins } = options;
  const maxBuffered = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const subscriptions = createSubscriptions(core.db, core.bus);
  const mode: ServerMode = options.mode ?? "prod";
  const startedAt = new Date().toISOString();

  const diagnostics = (): Diagnostics => {
    const counts = Object.fromEntries(
      (
        core.db
          .prepare("SELECT status, COUNT(*) AS n FROM effect_outbox GROUP BY status")
          .all() as { status: string; n: number }[]
      ).map((row) => [row.status, row.n]),
    );
    return {
      pid: process.pid,
      startedAt,
      node: process.version,
      provider: options.provider ?? { id: "unknown", description: "unknown" },
      capabilities: core.capabilities,
      clients: wss.clients.size,
      sessions: core.sessions.count(),
      activeRuns: listActiveRuns(core.db).length,
      terminals: core.terminals.count(),
      outbox: {
        pending: counts["pending"] ?? 0,
        running: counts["running"] ?? 0,
        failed: counts["failed"] ?? 0,
      },
    };
  };

  const http: Server = createServer((request, response) => {
    if (options.devWebUrl !== undefined && request.method === "GET" && request.url === "/") {
      response.writeHead(302, { Location: options.devWebUrl });
      response.end();
      return;
    }
    response.statusCode = 404;
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end("Not Found\n");
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  http.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!isAllowedOrigin(request.headers.origin, allowedOrigins)) {
      console.warn(`rejected WebSocket from origin: ${request.headers.origin ?? "(none)"}`);
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  wss.on("connection", (socket) => {
    let authenticated = false;
    const subs = new Map<number, () => void>();
    const helloTimer = setTimeout(
      () => socket.close(1008, "hello required"),
      options.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
    );

    const send = (frame: ServerFrame) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > maxBuffered) {
        socket.close(1013, "backpressure");
        return;
      }
      socket.send(encodeFrame(frame));
    };
    const reply = <M extends keyof RpcResults>(id: number, result: RpcResults[M]) =>
      send({ id, result });
    const fail = (id: number | null, error: unknown) => send({ id, error: toRpcError(error) });

    async function handle(frame: ClientFrame): Promise<void> {
      switch (frame.method) {
        case "hello":
          return reply<"hello">(frame.id, { capabilities: core.capabilities, mode });
        case "listProjects":
          return reply<"listProjects">(frame.id, listProjects(core.db));
        case "addProject": {
          let project;
          try {
            project = addProject(core.db, frame.params.path);
          } catch (error) {
            throw new RpcError("invalid", error instanceof Error ? error.message : "Invalid path.");
          }
          return reply<"addProject">(frame.id, project);
        }
        case "dispatchCommand":
          return reply<"dispatchCommand">(frame.id, core.sink.dispatch(frame.params));
        case "subscribeShell": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          subs.set(
            frame.id,
            subscriptions.subscribeShell((item) => send({ sub: frame.id, item }), frame.params),
          );
          return reply<"subscribeShell">(frame.id, {});
        }
        case "subscribeThread": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          subs.set(
            frame.id,
            subscriptions.subscribeThread((item) => send({ sub: frame.id, item }), frame.params),
          );
          return reply<"subscribeThread">(frame.id, {});
        }
        case "unsubscribe":
          subs.get(frame.params.sub)?.();
          subs.delete(frame.params.sub);
          return reply<"unsubscribe">(frame.id, {});
        case "getWorktreeStatus": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          const worktree = thread.worktree;
          const project = getProject(core.db, thread.projectId);
          if (worktree === undefined || project === null)
            return reply<"getWorktreeStatus">(frame.id, null);
          const info = await worktreeInfo(project.rootPath, worktree);
          return reply<"getWorktreeStatus">(frame.id, { ...worktree, ...info });
        }
        case "openTerminal": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          try {
            // worktree 是惰性创建的:终端的 cwd 必须已经存在
            if (thread.worktree !== undefined) {
              const project = getProject(core.db, thread.projectId);
              if (project === null) throw new Error("项目已不存在。");
              await ensureWorktree(project.rootPath, thread.worktree);
            }
            return reply<"openTerminal">(
              frame.id,
              core.terminals.open({
                threadId: thread.id,
                cwd: thread.cwd,
                cols: frame.params.cols,
                rows: frame.params.rows,
              }),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              `无法打开终端:${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        case "terminalInput":
          if (frame.params.data.length > MAX_TERMINAL_INPUT)
            throw new RpcError("invalid", "Input is too large.");
          core.terminals.write(frame.params.threadId, frame.params.data);
          return reply<"terminalInput">(frame.id, {});
        case "terminalResize":
          core.terminals.resize(frame.params.threadId, frame.params.cols, frame.params.rows);
          return reply<"terminalResize">(frame.id, {});
        case "closeTerminal":
          core.terminals.close(frame.params.threadId);
          return reply<"closeTerminal">(frame.id, {});
        case "subscribeTerminal": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          const off = core.terminals.subscribe(
            frame.params.threadId,
            frame.params.afterOffset,
            (item) => send({ sub: frame.id, item }),
          );
          if (off === null) throw new RpcError("not_found", "No terminal for this thread.");
          subs.set(frame.id, off);
          return reply<"subscribeTerminal">(frame.id, {});
        }
        case "getDiagnostics":
          if (mode !== "dev")
            throw new RpcError("not_found", "Diagnostics are only available in dev mode.");
          return reply<"getDiagnostics">(frame.id, diagnostics());
        case "probeProvider":
          if (mode !== "dev")
            throw new RpcError("not_found", "Diagnostics are only available in dev mode.");
          return reply<"probeProvider">(frame.id, await core.probeProvider());
        case "getTurnDiff": {
          try {
            return reply<"getTurnDiff">(frame.id, await core.checkpoints.getTurnDiff(frame.params));
          } catch (error) {
            throw new RpcError("not_found", error instanceof Error ? error.message : "No diff.");
          }
        }
      }
    }

    socket.on("message", (data, isBinary) => {
      // 协议只用文本帧
      const decoded =
        !isBinary && Buffer.isBuffer(data)
          ? decodeFrame(data.toString("utf8"))
          : Option.none<ClientFrame>();
      if (Option.isNone(decoded)) {
        if (!authenticated) return socket.close(1008, "hello required");
        return send({ id: null, error: { code: "invalid", message: "Invalid frame." } });
      }
      const frame = decoded.value;
      if (!authenticated) {
        if (frame.method !== "hello" || !tokensEqual(token, frame.params.token)) {
          send({ id: frame.id, error: { code: "unauthorized", message: "Unauthorized." } });
          return socket.close(1008, "unauthorized");
        }
        authenticated = true;
        clearTimeout(helloTimer);
      }
      handle(frame).catch((error: unknown) => fail(frame.id, error));
    });

    // 没有 error 监听时,ws 遇到非法帧会抛出未捕获异常让进程退出。
    socket.on("error", (error) => console.error("WebSocket error", error));
    socket.on("close", () => {
      clearTimeout(helloTimer);
      for (const off of subs.values()) off();
      subs.clear();
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port, options.host ?? "127.0.0.1", resolve);
  });

  return {
    port: (http.address() as AddressInfo).port,
    /** 停止接受新连接并断开现有连接。 */
    async close(): Promise<void> {
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

export type WsServer = Awaited<ReturnType<typeof startWsServer>>;
