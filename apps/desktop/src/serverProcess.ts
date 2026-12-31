import { messages } from "./i18n.ts";
import { isClearCachesRequest, type ClearCachesReply } from "@zulv/shared/desktopIpc";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

export interface ServerHandle {
  /** 服务端打印的 `open:` 地址(带 owner token)。 */
  readonly url: string;
  readonly origin: string;
  /** 进程退出时 resolve(正常停止或意外退出都会)。 */
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /**
   * 先让服务端优雅退出(它会收拾 agent 和终端),超时再强杀。macOS / Linux 发 SIGTERM;
   * Windows 没有能让对方收拾的信号(`kill()` 什么信号都是直接结束),改成断开 IPC 通道,服务端收到 `disconnect` 就退出。
   */
  stop(): Promise<void>;
  /**
   * 立即强杀(同步,只给进程退出钩子用),保证主进程一死服务端必死、不留孤儿占端口。
   * Windows 上连它起的 agent、终端一起结束(没有进程组,只杀服务端的话 agent 会留下来)。
   */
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
  /** 服务端经 IPC 请壳清缓存(见 `@zulv/shared/desktopIpc`)。 */
  readonly clearCaches?: () => Promise<void>;
  /** 测试注入;默认 `process.platform`。 */
  readonly platform?: NodeJS.Platform;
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

/** 连子孙一起立即结束(同步)。Windows 用 `taskkill /T /F`;起不来时退回只杀它自己。 */
function forceKill(child: ChildProcess, platform: NodeJS.Platform): void {
  if (platform === "win32" && child.pid !== undefined) {
    const result = spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    if (result.error === undefined) return;
  }
  child.kill("SIGKILL");
}

/** 拉起服务端子进程,等到它报告地址。启动失败(提前退出、超时)会带上它最后的输出。 */
export function startServer(options: StartServerOptions): Promise<ServerHandle> {
  const platform = options.platform ?? process.platform;
  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    // 第四个是 IPC 通道:Windows 上靠断开它让服务端优雅退出(见 stop),壳意外没了服务端也能马上知道
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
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
  child.on("message", (message) => {
    const { clearCaches } = options;
    if (clearCaches === undefined || !isClearCachesRequest(message)) return;
    const reply = (error?: string) => {
      const answer: ClearCachesReply = {
        type: "zulv:clear-caches:done",
        id: message.id,
        ...(error === undefined ? {} : { error }),
      };
      // 服务端已经退出了就算了
      if (child.connected) child.send(answer, () => {});
    };
    clearCaches().then(
      () => reply(),
      (error: unknown) => reply(error instanceof Error ? error.message : String(error)),
    );
  });
  // 服务端退出时通道跟着断,别让 EPIPE 之类变成未处理的错误
  child.on("error", () => {});

  const stop = async (): Promise<void> => {
    if (hasExited) return;
    if (platform === "win32") {
      try {
        if (child.connected) child.disconnect();
        else forceKill(child, platform);
      } catch {
        forceKill(child, platform);
      }
    } else child.kill("SIGTERM");
    const timer = setTimeout(() => forceKill(child, platform), options.killAfterMs ?? 9000);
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
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        log(line.replace(/\r$/, ""));
        const ready = parseReadyLine(line);
        if (ready !== null && !settled) {
          settled = true;
          clearTimeout(timeout);
          resolve({
            ...ready,
            exited,
            stop,
            kill: () => {
              if (!hasExited) forceKill(child, platform);
            },
          });
        }
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) if (line !== "") log(line);
    });
    child.once("error", (error) => fail(messages().spawnFailed(error.message)));
    void exited.then(({ code, signal }) =>
      fail(messages().exitedBeforeReady(messages().exitReason(signal, code))),
    );
  });
}
