import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { format } from "node:util";

/**
 * 本地文件日志(服务端和桌面壳共用):排查崩溃用,不联网、不上报。
 * 同步写(量很小,崩溃前的最后一行也不会丢),单个文件超过 `maxBytes` 就滚动成 `.1`、`.2`…,只留 `keep` 份。
 */
export type LogLevel = "debug" | "info" | "warn" | "error" | "fatal";

export interface FileLog {
  readonly path: string;
  write(level: LogLevel, ...args: ReadonlyArray<unknown>): void;
}

export interface FileLogOptions {
  readonly dir: string;
  /** 文件名,如 `server.log`。 */
  readonly name: string;
  readonly maxBytes?: number;
  /** 包括当前这份在内一共留几份。 */
  readonly keep?: number;
  readonly now?: () => Date;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_KEEP = 3;

/** 访问令牌、配对码、Bearer 凭据不能写进文件(服务端启动时会打印带 owner token 的地址)。 */
export function redact(text: string): string {
  return text
    .replace(/([#?&](?:token|pair)=)[^\s&"']+/gi, "$1[redacted]")
    .replace(/(Bearer\s+)[^\s"']+/gi, "$1[redacted]");
}

/** 一行日志:`2026-01-01T00:00:00.000Z ERROR message`;多行(堆栈)原样保留,下一行缩进以便阅读。纯函数,方便测试。 */
export function formatLine(level: LogLevel, args: ReadonlyArray<unknown>, at: Date): string {
  const body = redact(format(...args)).replace(/\n/g, "\n    ");
  return `${at.toISOString()} ${level.toUpperCase().padEnd(5)} ${body}\n`;
}

function rotate(path: string, keep: number): void {
  rmSync(`${path}.${keep - 1}`, { force: true });
  for (let index = keep - 2; index >= 1; index--)
    try {
      renameSync(`${path}.${index}`, `${path}.${index + 1}`);
    } catch {
      // 这一份不存在,跳过
    }
  if (keep > 1) renameSync(path, `${path}.1`);
  else rmSync(path, { force: true });
}

export function createFileLog(options: FileLogOptions): FileLog {
  const path = join(options.dir, options.name);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const keep = Math.max(1, options.keep ?? DEFAULT_KEEP);
  const now = options.now ?? (() => new Date());
  let size: number | null = null;
  let broken = false;
  return {
    path,
    write(level, ...args) {
      if (broken) return;
      // 日志本身绝不能让程序出错(磁盘满、权限):写不了就放弃,以后都不再试
      try {
        const line = formatLine(level, args, now());
        if (size === null) {
          mkdirSync(options.dir, { recursive: true });
          size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
        }
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes) {
          rotate(path, keep);
          size = 0;
        }
        appendFileSync(path, line);
        size += Buffer.byteLength(line);
      } catch {
        broken = true;
      }
    },
  };
}

type ConsoleMethod = "log" | "info" | "warn" | "error";
const CONSOLE_LEVELS: Readonly<Record<ConsoleMethod, LogLevel>> = {
  log: "info",
  info: "info",
  warn: "warn",
  error: "error",
};

/** 控制台输出照常,同时抄一份到文件(`debug` 太啰嗦,不记)。这样不用改现有的 `console.*` 调用。 */
export function teeConsole(log: FileLog, target: Console = console): void {
  for (const method of Object.keys(CONSOLE_LEVELS) as ConsoleMethod[]) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => {
      original(...args);
      log.write(CONSOLE_LEVELS[method], ...args);
    };
  }
}

/**
 * 记下进程是怎么死的:未捕获的异常(含没人接的 rejection)和退出码。
 * 用 `uncaughtExceptionMonitor`:只旁听,不改变 Node 原有的行为(照样崩溃退出)。
 */
export function logCrashes(log: FileLog, proc: NodeJS.Process = process): void {
  proc.on("uncaughtExceptionMonitor", (error, origin) => log.write("fatal", origin, error));
  proc.on("exit", (code) => log.write(code === 0 ? "info" : "warn", `process exit (code ${code})`));
}
