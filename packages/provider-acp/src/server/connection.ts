import { launchSpec } from "@zulv/provider-core/server/launch";
import { killProcessGroup } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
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
    data?: unknown;
  };
}

const ERROR_DETAIL_CHARS = 300;

/** agent 回的 JSON-RPC 错误:`message` 是拼好的 `code: message (detail)`,另外原样留着 `code` 和 `data`。 */
export class AcpRequestError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(message: string, code: number, data: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/**
 * agent 常把真正的原因放在 error.data 里(-32603 的 message 只有 "Internal error"),
 * 取出来接在 message 后面;字符串、{details|message|error|reason} 字段,否则取 JSON 的开头。
 */
export function errorDetail(data: unknown): string {
  if (data === undefined || data === null) return "";
  let text = "";
  if (typeof data === "string") text = data;
  else if (typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["details", "message", "error", "reason"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim() !== "") {
        text = value;
        break;
      }
    }
    if (text === "") {
      try {
        text = JSON.stringify(data) ?? "";
      } catch {
        text = "";
      }
    }
  } else text = JSON.stringify(data) ?? "";
  text = text.trim();
  return text.length > ERROR_DETAIL_CHARS ? `${text.slice(0, ERROR_DETAIL_CHARS)}…` : text;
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

const STDERR_TAIL_CHARS = 4000;
const STDERR_REASON_CHARS = 300;

/** agent 退出前最后一行输出(命令不对、没登录、版本太旧这类原因几乎都写在 stderr 最后),截短;没有就是空串。 */
const lastLine = (text: string): string => {
  const line =
    text
      .split("\n")
      .map((item) => item.trim())
      .filter((item) => item !== "")
      .pop() ?? "";
  return line.length > STDERR_REASON_CHARS ? `${line.slice(0, STDERR_REASON_CHARS)}…` : line;
};

export interface AcpSpawnOptions {
  readonly command: string;
  readonly args?: ReadonlyArray<string>;
  readonly cwd?: string;
  /** 在当前进程环境之上追加的环境变量。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 想看 agent 的 stderr 时给(stderr 总会原样转到本进程的 stderr)。 */
  readonly onStderr?: (chunk: string) => void;
}

export interface AcpExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

type ExitHandler = (info: AcpExitInfo) => void;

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
  /** spawn 出来的 agent 进程;用现成的流(测试)时是 null。 */
  readonly pid: number | null = null;

  /**
   * - `string`:用当前 node 运行的脚本路径。
   * - `AcpSpawnOptions`:任意命令行。
   * - `AcpConnectionStreams`:现成的流(测试用)。
   */
  constructor(source: string | AcpSpawnOptions | AcpConnectionStreams) {
    if (typeof source === "string" || "command" in source) {
      const spec: AcpSpawnOptions =
        typeof source === "string" ? { command: process.execPath, args: [source] } : source;
      // Windows 上 npm 装的 agent 是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
      const launch = launchSpec(spec.command, spec.args ?? [], {
        env: { ...process.env, ...spec.env },
      });
      const agent = spawn(launch.command, [...launch.args], {
        ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
        ...(spec.env === undefined ? {} : { env: { ...process.env, ...spec.env } }),
        ...(launch.shell === true ? { shell: true } : {}),
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        // Windows:桌面版的服务端没有控制台,不加这个每个 agent 都会挂一个黑色的控制台窗口
        windowsHide: true,
      });
      const onStderr = spec.onStderr;
      // 原样转到本进程的 stderr(和以前继承时一样),需要的话再给调用方看一份;自己留最后一段,进程退出时带进错误信息
      let stderrTail = "";
      agent.stderr.on("data", (chunk: Buffer) => {
        process.stderr.write(chunk);
        const text = chunk.toString("utf8");
        stderrTail = (stderrTail + text).slice(-STDERR_TAIL_CHARS);
        onStderr?.(text);
      });

      this.pid = agent.pid ?? null;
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
        const reason = lastLine(stderrTail);
        this.rejectPending(
          new Error(
            `agent exited: code=${code}, signal=${signal}${reason === "" ? "" : `: ${reason}`}`,
          ),
        );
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
      const detail = errorDetail(message.error.data);
      waiting.reject(
        new AcpRequestError(
          `${message.error.code}: ${message.error.message}${detail === "" || message.error.message.includes(detail) ? "" : ` (${detail})`}`,
          message.error.code,
          message.error.data,
        ),
      );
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

    // 连接已经关了(例如等用户时被取消),回复没有意义也不该抛错
    const reply = (result: unknown) => {
      if (replied || this.closed) return;
      this.write({ id: message.id, result });
      replied = true;
    };

    const fail = (error: unknown) => {
      if (replied || this.closed) return;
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
