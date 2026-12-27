import { launchSpec } from "@zulv/provider-core/server/launch";
import { killProcessGroup } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

export type PiRecord = Record<string, unknown>;

export interface PiSpawnOptions {
  readonly command: string;
  readonly args?: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface PiExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export class PiRpcError extends Error {
  override readonly name = "PiRpcError";
}

/** 单条记录的上限;更大的记录(例如超大图片)被丢弃,避免内存被撑爆。 */
export const MAX_RECORD_CHARS = 16 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * pi 的帧以 LF 分隔、去掉末尾 CR。不能用 readline:它还会按 U+2028/U+2029 切行,把合法的 JSON 字符串切坏。
 */
export function createJsonlFramer(maxRecordChars = MAX_RECORD_CHARS) {
  let buffer = "";
  let dropping = false;
  return (chunk: string): { lines: string[]; dropped: number } => {
    const lines: string[] = [];
    let dropped = 0;
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      const end = newline < 0 ? chunk.length : newline;
      if (!dropping) {
        if (buffer.length + end - start > maxRecordChars) {
          dropped += 1;
          buffer = "";
          dropping = true;
        } else buffer += chunk.slice(start, end);
      }
      if (newline < 0) break;
      if (!dropping && buffer.length > 0)
        lines.push(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
      buffer = "";
      dropping = false;
      start = newline + 1;
    }
    return { lines, dropped };
  };
}

interface Pending {
  readonly command: string;
  readonly resolve: (record: PiRecord) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** `pi --mode rpc` 的连接:stdin/stdout 上的 JSONL;命令带字符串 id,响应是 `type: "response"` 的记录,其余都是事件。 */
export class PiRpcConnection {
  private readonly pending = new Map<string, Pending>();
  private eventListener: (record: PiRecord) => void = () => {};
  private exitListener: (info: PiExitInfo) => void = () => {};
  private readonly child;
  private closed = false;

  /** pi 进程的 pid;spawn 失败时是 null。 */
  get pid(): number | null {
    return this.child.pid ?? null;
  }

  constructor(options: PiSpawnOptions) {
    // Windows 上 pi 是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
    const launch = launchSpec(options.command, options.args ?? [], {
      env: { ...process.env, ...options.env },
    });
    this.child = spawn(launch.command, [...launch.args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      ...(launch.shell === true ? { shell: true } : {}),
      stdio: ["pipe", "pipe", "inherit"],
      detached: process.platform !== "win32",
      // Windows:不加这个,pi 会在桌面上挂一个控制台窗口
      windowsHide: true,
    });
    const decoder = new StringDecoder("utf8");
    const frame = createJsonlFramer();
    this.child.stdout.on("data", (chunk: Buffer) => {
      const { lines, dropped } = frame(decoder.write(chunk));
      if (dropped > 0) console.warn("dropped an oversized pi record");
      for (const line of lines) this.handleLine(line);
    });
    // 子进程退出后继续写 stdin 会触发 EPIPE;已有 close/exit 处理,这里只吞掉
    this.child.stdin.on("error", () => {});
    this.child.on("error", (error) => this.fail(error));
    this.child.on("close", (code, signal) => {
      this.fail(new PiRpcError(`pi exited: code=${code}, signal=${signal}`));
      this.exitListener({ code, signal });
    });
  }

  onEvent(listener: (record: PiRecord) => void): void {
    this.eventListener = listener;
  }

  onExit(listener: (info: PiExitInfo) => void): void {
    this.exitListener = listener;
  }

  send(record: PiRecord): void {
    if (this.closed) throw new PiRpcError("pi connection is closed");
    this.child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  /** 发一条命令并等它的响应;`success: false`、超时、进程退出都会 reject。返回响应里的 data。 */
  request(record: PiRecord, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<unknown> {
    const id = randomUUID();
    const command = String(record["type"]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new PiRpcError(`pi ${command} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        command,
        timer,
        reject,
        resolve: (response) => {
          if (response["success"] === false)
            reject(new PiRpcError(String(response["error"] ?? `pi ${command} failed`)));
          else resolve(response["data"]);
        },
      });
      try {
        this.send({ ...record, id });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new PiRpcError(String(error)));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.fail(new PiRpcError("pi connection closed"));
    if (!this.child.stdin.destroyed) this.child.stdin.end();
    killProcessGroup(this.child);
  }

  private handleLine(line: string): void {
    let record: PiRecord;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null) return;
      record = parsed as PiRecord;
    } catch {
      return; // pi 启动时可能先打印非协议文本
    }
    if (record["type"] === "response" && typeof record["id"] === "string") {
      const waiting = this.pending.get(record["id"]);
      if (waiting === undefined) return;
      this.pending.delete(record["id"]);
      clearTimeout(waiting.timer);
      waiting.resolve(record);
      return;
    }
    this.eventListener(record);
  }

  private fail(error: Error): void {
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(error);
    }
    this.pending.clear();
  }
}
