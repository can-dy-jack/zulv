import type { TerminalInfo, TerminalStreamItem } from "@zulv/contracts";
import * as pty from "@lydell/node-pty";

const DEFAULT_MAX_BUFFER = 256 * 1024;
const FLUSH_MS = 16;
const KILL_AFTER_MS = 2000;

export interface TerminalsOptions {
  /** 每个终端在服务端保留的最近输出(字符数);重连、刷新页面时靠它还原屏幕。 */
  readonly maxBuffer?: number;
  /** 默认用 `$SHELL`,没有就 `/bin/sh`。 */
  readonly shell?: string;
  readonly shellArgs?: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
}

type Exited = { exitCode: number | null; signal: number | null };

interface Terminal {
  readonly pty: pty.IPty;
  readonly pid: number;
  cols: number;
  rows: number;
  exited: Exited | null;
  /** 最近输出,分块存放,超过两倍上限时才从前面裁。 */
  chunks: string[];
  length: number;
  /** chunks 里第一个字符的偏移;`baseOffset + length` 是已产生的字符总数。 */
  baseOffset: number;
  /** 等待合并发送的输出(每 16ms 一批)。 */
  pending: string;
  pendingFrom: number;
  timer: ReturnType<typeof setTimeout> | null;
  readonly listeners: Set<(item: TerminalStreamItem) => void>;
}

/**
 * 每个线程最多一个 pty 终端,由服务端拥有:断开浏览器、刷新页面都不会结束它,
 * 重连时从偏移续传。输出走独立的流,不进事件表。
 */
export function createTerminals(options: TerminalsOptions = {}) {
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const terminals = new Map<string, Terminal>();

  const infoOf = (terminal: Terminal): TerminalInfo => ({
    pid: terminal.pid,
    cols: terminal.cols,
    rows: terminal.rows,
    exited: terminal.exited,
  });

  const emit = (terminal: Terminal, item: TerminalStreamItem) => {
    for (const listener of [...terminal.listeners]) {
      try {
        listener(item);
      } catch (error) {
        console.error("terminal listener failed", error);
      }
    }
  };

  const flush = (terminal: Terminal) => {
    if (terminal.timer !== null) clearTimeout(terminal.timer);
    terminal.timer = null;
    if (terminal.pending === "") return;
    const data = terminal.pending;
    const offset = terminal.pendingFrom;
    terminal.pending = "";
    emit(terminal, { kind: "output", offset, data });
  };

  const append = (terminal: Terminal, data: string) => {
    if (terminal.pending === "") terminal.pendingFrom = terminal.baseOffset + terminal.length;
    terminal.pending += data;
    terminal.chunks.push(data);
    terminal.length += data.length;
    if (terminal.length > maxBuffer * 2) {
      const joined = terminal.chunks.join("");
      const cut = joined.length - maxBuffer;
      terminal.chunks = [joined.slice(cut)];
      terminal.baseOffset += cut;
      terminal.length = maxBuffer;
    }
    terminal.timer ??= setTimeout(() => flush(terminal), FLUSH_MS);
  };

  const buffered = (terminal: Terminal) => {
    const joined = terminal.chunks.join("");
    // 只保留最近 maxBuffer 个字符
    if (joined.length <= maxBuffer) return { data: joined, from: terminal.baseOffset };
    const cut = joined.length - maxBuffer;
    return { data: joined.slice(cut), from: terminal.baseOffset + cut };
  };

  const killTree = (terminal: Terminal) => {
    if (terminal.exited !== null) return;
    try {
      terminal.pty.kill("SIGHUP");
    } catch {
      // 已经退出
    }
    setTimeout(() => {
      if (terminal.exited !== null) return;
      try {
        if (process.platform === "win32") terminal.pty.kill();
        else process.kill(-terminal.pid, "SIGKILL");
      } catch {
        // 已经退出
      }
    }, KILL_AFTER_MS).unref();
  };

  return {
    count: (): number => [...terminals.values()].filter((t) => t.exited === null).length,

    get(threadId: string): TerminalInfo | null {
      const terminal = terminals.get(threadId);
      return terminal === undefined ? null : infoOf(terminal);
    },

    /** 线程已有活着的终端就接回它;否则(没有或已退出)新开一个。 */
    open(input: { threadId: string; cwd: string; cols: number; rows: number }): TerminalInfo {
      const existing = terminals.get(input.threadId);
      if (existing !== undefined && existing.exited === null) return infoOf(existing);

      const shell = options.shell ?? process.env.SHELL ?? "/bin/sh";
      const child = pty.spawn(shell, [...(options.shellArgs ?? ["-l"])], {
        name: "xterm-256color",
        cols: input.cols,
        rows: input.rows,
        cwd: input.cwd,
        env: {
          ...process.env,
          ...options.env,
          TERM: "xterm-256color",
          COLORTERM: "truecolor",
        } as Record<string, string>,
      });
      const terminal: Terminal = {
        pty: child,
        pid: child.pid,
        cols: input.cols,
        rows: input.rows,
        exited: null,
        chunks: [],
        length: 0,
        baseOffset: 0,
        pending: "",
        pendingFrom: 0,
        timer: null,
        listeners: new Set(),
      };
      child.onData((data) => append(terminal, data));
      child.onExit(({ exitCode, signal }) => {
        terminal.exited = { exitCode, signal: signal ?? null };
        flush(terminal);
        emit(terminal, { kind: "exit", exitCode, signal: signal ?? null });
      });
      terminals.set(input.threadId, terminal);
      return infoOf(terminal);
    },

    write(threadId: string, data: string): void {
      const terminal = terminals.get(threadId);
      if (terminal === undefined || terminal.exited !== null) return;
      terminal.pty.write(data);
    },

    resize(threadId: string, cols: number, rows: number): void {
      const terminal = terminals.get(threadId);
      if (terminal === undefined || terminal.exited !== null) return;
      terminal.pty.resize(cols, rows);
      terminal.cols = cols;
      terminal.rows = rows;
    },

    /**
     * 订阅输出:游标合法就只补发 afterOffset 之后的,否则(第一次、游标太旧或比现在还新)发快照。
     * 之后是实时输出;终端已退出时会补一条 exit。返回取消函数,没有这个终端返回 null。
     */
    subscribe(
      threadId: string,
      afterOffset: number | undefined,
      send: (item: TerminalStreamItem) => void,
    ): (() => void) | null {
      const terminal = terminals.get(threadId);
      if (terminal === undefined) return null;
      flush(terminal); // 把还没发出去的合并输出先发给已有订阅者,保证新订阅者的起点是干净的
      const end = terminal.baseOffset + terminal.length;
      const { data, from } = buffered(terminal);
      if (afterOffset !== undefined && afterOffset >= from && afterOffset <= end) {
        const missed = data.slice(afterOffset - from);
        if (missed !== "") send({ kind: "output", offset: afterOffset, data: missed });
      } else send({ kind: "snapshot", offset: end, data });
      if (terminal.exited !== null) send({ kind: "exit", ...terminal.exited });
      terminal.listeners.add(send);
      return () => terminal.listeners.delete(send);
    },

    /** 结束终端(含它起的所有子进程)并忘掉它。没有就什么也不做。 */
    close(threadId: string): void {
      const terminal = terminals.get(threadId);
      if (terminal === undefined) return;
      terminals.delete(threadId);
      if (terminal.timer !== null) clearTimeout(terminal.timer);
      terminal.timer = null;
      terminal.listeners.clear();
      killTree(terminal);
    },

    closeAll(): void {
      for (const threadId of [...terminals.keys()]) this.close(threadId);
    },
  };
}

export type Terminals = ReturnType<typeof createTerminals>;
