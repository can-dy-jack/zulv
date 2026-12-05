import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

interface JsonRpcMessage {
  readonly id?: number | string | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
  readonly error?: {
    code: number;
    message: string;
  };
}

type JsonRpcNotification = JsonRpcMessage & { readonly method: string };
type JsonRpcRequest = JsonRpcMessage & {
  readonly method: string;
  readonly id: number | string;
};

type NotificationHandler = (message: JsonRpcNotification) => void;
type RequestHandler = (
  message: JsonRpcRequest,
  reply: (result: unknown) => void,
) => void | Promise<void>;
type RawMessageHandler = (direction: "inbound" | "outbound", line: string) => void;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

export interface AcpConnectionStreams {
  readonly input: Readable;
  readonly output: Writable;
  close(): void;
}

export interface AcpSpawnOptions {
  readonly command: string;
  readonly args?: ReadonlyArray<string>;
  readonly cwd?: string;
}

export interface AcpExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

type ExitHandler = (info: AcpExitInfo) => void;

const KILL_GRACE_MS = 2000;

/** 只杀自己 spawn 出来的进程组(detached 时 pid 即组 id);SIGTERM 之后超时补 SIGKILL。 */
function killProcessGroup(agent: ChildProcess): void {
  const pid = agent.pid;
  if (pid === undefined || agent.exitCode !== null || agent.signalCode !== null) return;
  const send = (signal: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") agent.kill(signal);
      else process.kill(-pid, signal);
    } catch {
      // 进程已经不在了
    }
  };
  send("SIGTERM");
  setTimeout(() => {
    if (agent.exitCode === null && agent.signalCode === null) send("SIGKILL");
  }, KILL_GRACE_MS).unref();
}

export class AcpConnection {
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly closeTransport: () => void;
  private readonly lines;

  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private notificationHandler?: NotificationHandler;
  private requestHandler?: RequestHandler;
  private rawMessageHandler?: RawMessageHandler;
  private exitHandler?: ExitHandler;
  private closed = false;

  /**
   * - `string`:用当前 node 运行的脚本路径。
   * - `AcpSpawnOptions`:任意命令行。
   * - `AcpConnectionStreams`:现成的流(测试用)。
   */
  constructor(source: string | AcpSpawnOptions | AcpConnectionStreams) {
    if (typeof source === "string" || "command" in source) {
      const spec: AcpSpawnOptions =
        typeof source === "string" ? { command: process.execPath, args: [source] } : source;
      const agent = spawn(spec.command, [...(spec.args ?? [])], {
        ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
        stdio: ["pipe", "pipe", "inherit"],
        detached: process.platform !== "win32",
      });

      this.input = agent.stdout;
      this.output = agent.stdin;
      this.closeTransport = () => {
        if (!agent.stdin.destroyed) {
          agent.stdin.end();
        }
        killProcessGroup(agent);
      };

      agent.on("error", (error) => {
        this.rejectPending(error);
        this.exitHandler?.({ code: null, signal: null });
      });

      agent.on("close", (code, signal) => {
        this.rejectPending(new Error(`agent exited: code=${code}, signal=${signal}`));
        this.exitHandler?.({ code, signal });
      });
    } else {
      this.input = source.input;
      this.output = source.output;
      this.closeTransport = () => source.close();
    }

    this.output.on("error", (error) => {
      this.rejectPending(error);
    });

    this.lines = createInterface({
      input: this.input,
      crlfDelay: Infinity,
    });

    this.lines.on("line", (line) => {
      this.handleLine(line);
    });
  }

  request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error("ACP connection is closed"));
    }

    const id = this.nextId++;

    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });

      try {
        this.write({ id, method, params });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.write({ method, params });
  }

  onNotification(handler: NotificationHandler): void {
    this.notificationHandler = handler;
  }

  onRequest(handler: RequestHandler): void {
    this.requestHandler = handler;
  }

  onRawMessage(handler: RawMessageHandler): void {
    this.rawMessageHandler = handler;
  }

  /** 子进程退出(含主动关闭后的退出)时调用。流模式下不会触发。 */
  onExit(handler: ExitHandler): void {
    this.exitHandler = handler;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;

    this.rejectPending(new Error("ACP connection closed"));
    this.lines.close();
    this.closeTransport();
  }

  private write(message: JsonRpcMessage): void {
    if (this.closed) {
      throw new Error("ACP connection is closed");
    }

    const line = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.rawMessageHandler?.("outbound", line);
    this.output.write(`${line}\n`);
  }

  private handleLine(line: string): void {
    if (line.trim().length === 0) return;

    this.rawMessageHandler?.("inbound", line);

    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      console.error("ignored invalid JSON line from agent");
      return;
    }

    if (message.method === undefined) {
      this.handleResponse(message);
      return;
    }

    if (message.id === undefined || message.id === null) {
      this.notificationHandler?.(message as JsonRpcNotification);
      return;
    }

    this.handleRequest(message as JsonRpcRequest);
  }

  private handleResponse(message: JsonRpcMessage): void {
    const id = Number(message.id);
    const waiting = this.pending.get(id);
    if (waiting === undefined) return;

    this.pending.delete(id);

    if (message.error !== undefined) {
      waiting.reject(new Error(`${message.error.code}: ${message.error.message}`));
    } else {
      waiting.resolve(message.result);
    }
  }

  private handleRequest(message: JsonRpcRequest): void {
    if (this.requestHandler === undefined) {
      this.write({
        id: message.id,
        error: {
          code: -32601,
          message: `No handler for ${message.method}`,
        },
      });
      return;
    }

    let replied = false;

    const reply = (result: unknown) => {
      if (replied) return;
      this.write({ id: message.id, result });
      replied = true;
    };

    const fail = (error: unknown) => {
      if (replied) return;
      this.write({
        id: message.id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      });
      replied = true;
    };

    try {
      const result = this.requestHandler(message, reply);
      if (result !== undefined) {
        void result.catch(fail);
      }
    } catch (error) {
      fail(error);
    }
  }

  private rejectPending(error: unknown): void {
    for (const waiting of this.pending.values()) {
      waiting.reject(error);
    }
    this.pending.clear();
  }
}
