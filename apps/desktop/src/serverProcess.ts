import { messages } from "./i18n.ts";
import { spawn } from "node:child_process";

export interface ServerHandle {
  /** 服务端打印的 `open:` 地址(带 owner token)。 */
  readonly url: string;
  readonly origin: string;
  /** 进程退出时 resolve(正常停止或意外退出都会)。 */
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** 先 SIGTERM 让服务端优雅退出(它会收拾 agent 和终端),超时再 SIGKILL。 */
  stop(): Promise<void>;
  /** 立即 SIGKILL(同步,只给进程退出钩子用),保证主进程一死服务端必死、不留孤儿占端口。 */
  kill(): void;
}

export interface StartServerOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly readyTimeoutMs?: number;
  readonly killAfterMs?: number;
  readonly onLog?: (line: string) => void;
}

/** 服务端启动完成时打印的那一行:`open: http://127.0.0.1:PORT/#token=…`。 */
export function parseReadyLine(line: string): { url: string; origin: string } | null {
  const match = /^open: (https?:\/\/\S+)$/.exec(line.trim());
  if (match?.[1] === undefined) return null;
  try {
    return { url: match[1], origin: new URL(match[1]).origin };
  } catch {
    return null;
  }
}

/** 拉起服务端子进程,等到它报告地址。启动失败(提前退出、超时)会带上它最后的输出。 */
export function startServer(options: StartServerOptions): Promise<ServerHandle> {
  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tail: string[] = [];
  const log = (line: string) => {
    tail.push(line);
    if (tail.length > 20) tail.shift();
    options.onLog?.(line);
  };

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  let hasExited = false;
  void exited.then(() => (hasExited = true));

  const stop = async (): Promise<void> => {
    if (hasExited) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), options.killAfterMs ?? 9000);
    await exited;
    clearTimeout(timer);
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void stop();
      reject(new Error(`${message}\n${tail.join("\n")}`.trim()));
    };
    const timeout = setTimeout(
      () => fail(messages().serverNotReady((options.readyTimeoutMs ?? 20_000) / 1000)),
      options.readyTimeoutMs ?? 20_000,
    );

    let pending = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        log(line);
        const ready = parseReadyLine(line);
        if (ready !== null && !settled) {
          settled = true;
          clearTimeout(timeout);
          resolve({ ...ready, exited, stop, kill: () => child.kill("SIGKILL") });
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) if (line !== "") log(line);
    });
    child.once("error", (error) => fail(messages().spawnFailed(error.message)));
    void exited.then(({ code, signal }) =>
      fail(messages().exitedBeforeReady(messages().exitReason(signal, code))),
    );
  });
}
